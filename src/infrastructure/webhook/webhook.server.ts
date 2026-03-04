/**
 * Webhook Server
 * Express server to receive Helius webhook payloads
 */

import express, { Express, Request, Response, NextFunction } from 'express';
import { Server } from 'http';
import crypto from 'crypto';
import { HeliusWebhookPayload, WebhookServerConfig } from './webhook.types';
import logger from '../../shared/utils/logger';

export type WebhookHandler = (transactions: HeliusWebhookPayload[]) => Promise<void>;

export class WebhookServer {
    private app: Express;
    private server: Server | null = null;
    private config: WebhookServerConfig;
    private handler: WebhookHandler | null = null;
    private summaryTimer: ReturnType<typeof setInterval> | null = null;
    private readonly SUMMARY_INTERVAL_MS = 60_000;
    private batchCountSinceSummary: number = 0;
    private txReceivedSinceSummary: number = 0;
    private swapsForwardedSinceSummary: number = 0;
    private malformedDroppedSinceSummary: number = 0;
    private nonSwapDroppedSinceSummary: number = 0;

    // ── Signature dedup ──────────────────────────────────────────
    // Prevents the same transaction from being processed twice when
    // Helius delivers duplicate webhook payloads (common under load).
    private recentSignatures: Set<string> = new Set();
    private readonly MAX_RECENT_SIGNATURES = 20_000;
    private dupDroppedSinceSummary: number = 0;

    constructor(config: WebhookServerConfig) {
        this.config = config;
        this.app = express();
        this.setupMiddleware();
        this.setupRoutes();
    }

    private setupMiddleware(): void {
        // Parse JSON bodies
        this.app.use(express.json({ limit: '10mb' }));

        // Request logging
        this.app.use((req: Request, _res: Response, next: NextFunction) => {
            logger.debug(`${req.method} ${req.path}`, {
                ip: req.ip,
                userAgent: req.get('user-agent'),
            });
            next();
        });

        // Auth header validation (if secret is configured)
        if (this.config.secret) {
            this.app.use(this.config.path, (req: Request, res: Response, next: NextFunction) => {
                const authHeader = req.get('Authorization') || '';
                const secret = this.config.secret || '';

                // Use timing-safe comparison to prevent timing attacks
                let isValid = false;
                if (authHeader.length === secret.length) {
                    isValid = crypto.timingSafeEqual(
                        Buffer.from(authHeader),
                        Buffer.from(secret)
                    );
                }

                if (!isValid) {
                    logger.warn('Webhook request with invalid auth header', {
                        ip: req.ip,
                        receivedHeader: authHeader?.substring(0, 10) + '...',
                    });
                    res.status(401).json({ error: 'Unauthorized' });
                    return;
                }
                next();
            });
        }
    }

    private setupRoutes(): void {
        // Health check endpoint
        this.app.get('/health', (_req: Request, res: Response) => {
            res.json({
                status: 'ok',
                uptime: process.uptime(),
                timestamp: new Date().toISOString(),
            });
        });

        // Webhook endpoint
        this.app.post(this.config.path, async (req: Request, res: Response) => {
            try {
                const payload = req.body as HeliusWebhookPayload[];

                logger.debug('📦 Webhook payload received', {
                    isArray: Array.isArray(payload),
                    length: Array.isArray(payload) ? payload.length : 0,
                });

                if (!Array.isArray(payload)) {
                    logger.warn('Received non-array webhook payload');
                    res.status(400).json({ error: 'Expected array of transactions' });
                    return;
                }

                // Validate each payload has required fields
                const validPayloads = payload.filter((tx: any) => {
                    if (!tx || typeof tx !== 'object') return false;
                    if (!tx.signature || typeof tx.signature !== 'string') return false;
                    if (!tx.feePayer || typeof tx.feePayer !== 'string') return false;
                    if (typeof tx.timestamp !== 'number') return false;
                    if (typeof tx.slot !== 'number') return false;
                    return true;
                }) as HeliusWebhookPayload[];

                const malformedDroppedCount = payload.length - validPayloads.length;

                if (malformedDroppedCount > 0) {
                    logger.warn(`Dropped ${malformedDroppedCount} malformed payload(s)`);
                }

                // Pre-filter: only forward SWAP transactions to the handler
                const swapPayloads = validPayloads.filter(tx => tx.type === 'SWAP');
                const droppedCount = validPayloads.length - swapPayloads.length;

                if (droppedCount > 0) {
                    logger.debug(`🔽 Pre-filter: dropped ${droppedCount}/${payload.length} non-SWAP transactions`);
                }

                // Dedup: drop signatures we've already seen recently.
                // Helius can deliver duplicates, especially under high load.
                const dedupedPayloads = swapPayloads.filter(tx => {
                    if (this.recentSignatures.has(tx.signature)) {
                        return false;
                    }
                    this.recentSignatures.add(tx.signature);
                    return true;
                });
                const dupDropped = swapPayloads.length - dedupedPayloads.length;
                this.dupDroppedSinceSummary += dupDropped;
                this.evictSignatureCacheIfNeeded();

                this.batchCountSinceSummary += 1;
                this.txReceivedSinceSummary += payload.length;
                this.swapsForwardedSinceSummary += dedupedPayloads.length;
                this.malformedDroppedSinceSummary += malformedDroppedCount;
                this.nonSwapDroppedSinceSummary += droppedCount;

                // Acknowledge immediately (best practice for webhooks)
                res.status(200).json({ received: true, count: payload.length, forwarded: dedupedPayloads.length });

                // Process asynchronously — only if there are unique SWAP transactions
                if (this.handler && dedupedPayloads.length > 0) {
                    this.processWebhook(dedupedPayloads).catch(err => {
                        logger.error('Error processing webhook:', err);
                    });
                }
            } catch (error) {
                logger.error('Error handling webhook request:', error);
                res.status(500).json({ error: 'Internal server error' });
            }
        });

        // 404 handler
        this.app.use((_req: Request, res: Response) => {
            res.status(404).json({ error: 'Not found' });
        });

        // Error handler
        this.app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
            logger.error('Unhandled error:', err);
            res.status(500).json({ error: 'Internal server error' });
        });
    }

    private async processWebhook(transactions: HeliusWebhookPayload[]): Promise<void> {
        if (!this.handler) {
            logger.warn('No webhook handler registered');
            return;
        }

        const startTime = Date.now();
        try {
            await this.handler(transactions);
            logger.debug(`Processed ${transactions.length} transactions in ${Date.now() - startTime}ms`);
        } catch (error) {
            logger.error('Webhook handler error:', error);
        }
    }

    /**
     * Evict oldest signatures when cache exceeds limit
     */
    private evictSignatureCacheIfNeeded(): void {
        if (this.recentSignatures.size <= this.MAX_RECENT_SIGNATURES) return;
        // Drop the oldest half
        const sigs = Array.from(this.recentSignatures);
        this.recentSignatures = new Set(sigs.slice(sigs.length - this.MAX_RECENT_SIGNATURES / 2));
    }

    private startSummaryLogger(): void {
        this.stopSummaryLogger();

        this.summaryTimer = setInterval(() => {
            if (this.batchCountSinceSummary === 0) {
                return;
            }

            const droppedTotal = this.malformedDroppedSinceSummary + this.nonSwapDroppedSinceSummary + this.dupDroppedSinceSummary;

            logger.info(
                `📊 Webhook traffic (${this.SUMMARY_INTERVAL_MS / 1000}s): batches=${this.batchCountSinceSummary}, received=${this.txReceivedSinceSummary}, forwardedSWAP=${this.swapsForwardedSinceSummary}, dropped=${droppedTotal}`
            );

            if (droppedTotal > 0) {
                logger.debug(
                    `Webhook drop breakdown: malformed=${this.malformedDroppedSinceSummary}, nonSWAP=${this.nonSwapDroppedSinceSummary}, duplicates=${this.dupDroppedSinceSummary}`
                );
            }

            this.batchCountSinceSummary = 0;
            this.txReceivedSinceSummary = 0;
            this.swapsForwardedSinceSummary = 0;
            this.malformedDroppedSinceSummary = 0;
            this.nonSwapDroppedSinceSummary = 0;
            this.dupDroppedSinceSummary = 0;
        }, this.SUMMARY_INTERVAL_MS);
    }

    private stopSummaryLogger(): void {
        if (this.summaryTimer) {
            clearInterval(this.summaryTimer);
            this.summaryTimer = null;
        }
    }

    /**
     * Register a handler for incoming webhook transactions
     */
    onWebhook(handler: WebhookHandler): void {
        this.handler = handler;
        logger.info('Webhook handler registered');
    }

    /**
     * Start the webhook server
     */
    async start(): Promise<void> {
        return new Promise((resolve, reject) => {
            try {
                const host = this.config.host || '0.0.0.0';
                this.server = this.app.listen(this.config.port, host, () => {
                    logger.info(`🚀 Webhook server listening on ${host}:${this.config.port}`);
                    logger.info(`   Webhook endpoint: POST ${this.config.path}`);
                    logger.info(`   Health check: GET /health`);
                    this.startSummaryLogger();
                    resolve();
                });

                this.server.on('error', (err) => {
                    logger.error('Webhook server error:', err);
                    reject(err);
                });
            } catch (error) {
                reject(error);
            }
        });
    }

    /**
     * Stop the webhook server
     */
    async stop(): Promise<void> {
        return new Promise((resolve) => {
            if (this.server) {
                this.server.close(() => {
                    this.stopSummaryLogger();
                    logger.info('Webhook server stopped');
                    this.server = null;
                    resolve();
                });
            } else {
                this.stopSummaryLogger();
                resolve();
            }
        });
    }

    /**
     * Get the Express app instance (for testing)
     */
    getApp(): Express {
        return this.app;
    }
}
