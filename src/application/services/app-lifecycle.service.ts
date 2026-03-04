/**
 * App Lifecycle Service
 *
 * Manages startup, shutdown, HTTP server binding, Helius webhook
 * registration, startup payload buffering, and keep-alive pinging.
 *
 * Extracted from the old ApplicationService God class — this service
 * owns NO business logic; it is pure infrastructure orchestration.
 */

import { IEventBus, ITelegramService } from '../../domain/ports';
import {
    BotStartedEvent,
    BotStoppedEvent,
    MonitoringStartedEvent,
} from '../../domain/events';
import { AppConfig, BotStatsDTO } from '../../shared/types';
import {
    WebhookServer,
    WebhookManager,
    WebhookProcessor,
    HeliusWebhookPayload,
} from '../../infrastructure/webhook';
import logger from '../../shared/utils/logger';

export type WebhookHandler = (payloads: HeliusWebhookPayload[]) => Promise<void>;

export class AppLifecycleService {
    private isRunning = false;
    private isReady = false;
    private webhookServer: WebhookServer | null = null;
    private webhookManager: WebhookManager | null = null;
    private webhookProcessor: WebhookProcessor | null = null;
    private keepAliveTimer: ReturnType<typeof setInterval> | null = null;

    // Startup buffer
    private pendingPayloads: HeliusWebhookPayload[][] = [];
    private startupBufferedBatches = 0;
    private startupBufferedTransactions = 0;
    private lastStartupBufferLogAt = 0;
    private readonly STARTUP_BUFFER_LOG_INTERVAL_MS = 15_000;

    private stats: BotStatsDTO = {
        startedAt: new Date(),
        transactionsProcessed: 0,
        whalesDetected: 0,
        tweetsPosted: 0,
        telegramMessagesSent: 0,
        errors: 0,
    };

    private webhookHandler: WebhookHandler | null = null;

    private telegramService: ITelegramService | null = null;

    constructor(
        private readonly eventBus: IEventBus,
        private readonly config: AppConfig,
    ) {}

    // ─── HTTP Server (early startup) ────────────────────────────

    async startHttpServerEarly(): Promise<void> {
        logger.info(`📡 Starting webhook server early (port: ${this.config.webhook.port}, path: ${this.config.webhook.path})...`);

        this.webhookProcessor = new WebhookProcessor({
            whaleThresholdSol: this.config.whaleThresholdSol,
            whaleThresholdUsd: this.config.whaleThresholdUsd,
            minProcessSol: this.config.webhook.minProcessSol,
            minProcessUsd: this.config.webhook.minProcessUsd,
            highValueThresholdUsd: this.config.dbSaveThresholdUsd,
        });

        this.webhookServer = new WebhookServer({
            port: this.config.webhook.port,
            path: this.config.webhook.path,
            secret: this.config.webhook.secret,
        });

        this.webhookServer.onWebhook(async (payloads: HeliusWebhookPayload[]) => {
            if (this.isReady && this.webhookHandler) {
                await this.webhookHandler(payloads);
            } else {
                this.bufferStartupPayloads(payloads);
            }
        });

        await this.webhookServer.start();
        logger.info('✅ HTTP server is up — Helius can reach us now');
        this.startKeepAlive();
    }

    /**
     * Adopt HTTP server + buffered payloads from an early-started instance.
     */
    adoptFrom(early: AppLifecycleService): void {
        this.webhookServer = early.webhookServer;
        this.webhookProcessor = early.webhookProcessor;
        this.keepAliveTimer = early.keepAliveTimer;
        this.pendingPayloads = early.pendingPayloads;
        this.startupBufferedBatches = early.startupBufferedBatches;
        this.startupBufferedTransactions = early.startupBufferedTransactions;
        this.lastStartupBufferLogAt = early.lastStartupBufferLogAt;

        if (this.webhookServer) {
            this.webhookServer.onWebhook(async (payloads: HeliusWebhookPayload[]) => {
                if (this.isReady && this.webhookHandler) {
                    await this.webhookHandler(payloads);
                } else {
                    this.bufferStartupPayloads(payloads);
                }
            });
        }

        // Prevent the early instance from stopping shared resources
        early.webhookServer = null;
        early.webhookProcessor = null;
        early.keepAliveTimer = null;
        early.pendingPayloads = [];

        logger.info('✅ Adopted HTTP server from early bootstrap');
    }

    // ─── Full Start ─────────────────────────────────────────────

    async start(): Promise<void> {
        logger.info('🐋 Starting Whale Tracker Bot (full init)...');
        this.logConfiguration();

        if (!this.config.webhook.publicUrl) {
            throw new Error('WEBHOOK_PUBLIC_URL is required.');
        }

        this.isRunning = true;
        this.stats.startedAt = new Date();
        this.eventBus.publish(new BotStartedEvent({ startedAt: this.stats.startedAt }));

        await this.registerHeliusWebhook();

        // Start Telegram polling so the bot can receive commands
        if (this.telegramService) {
            await this.telegramService.start();
        }

        this.isReady = true;

        // Drain buffered payloads
        if (this.pendingPayloads.length > 0 && this.webhookHandler) {
            const batchCount = this.pendingPayloads.length;
            const txCount = this.pendingPayloads.reduce((t, b) => t + b.length, 0);
            logger.info(`📦 Startup queue ready: draining ${batchCount} batch(es), ${txCount} tx`);
            const start = Date.now();
            for (const batch of this.pendingPayloads) {
                await this.webhookHandler(batch);
            }
            logger.info(`✅ Startup queue drained in ${Date.now() - start}ms`);
            this.pendingPayloads = [];
        }

        logger.info('✅ Bot started successfully!');
    }

    async stop(): Promise<void> {
        logger.info('Stopping Whale Tracker Bot...');
        this.isRunning = false;
        if (this.telegramService) {
            try { await this.telegramService.stop(); } catch (e) { logger.warn('Error stopping Telegram:', e); }
        }
        if (this.webhookServer) await this.webhookServer.stop();
        if (this.webhookProcessor) this.webhookProcessor.stopSolPriceUpdates();
        this.stopKeepAlive();
        this.logFinalStats();
        this.eventBus.publish(new BotStoppedEvent({
            stoppedAt: new Date(),
            stats: {
                transactionsProcessed: this.stats.transactionsProcessed,
                whalesDetected: this.stats.whalesDetected,
                tweetsPosted: this.stats.tweetsPosted,
                errors: this.stats.errors,
            },
        }));
        logger.info('✅ Bot stopped successfully');
    }

    // ─── Webhook Handler Registration ───────────────────────────

    setTelegramService(service: ITelegramService): void {
        this.telegramService = service;
    }

    setWebhookHandler(handler: WebhookHandler): void {
        this.webhookHandler = handler;
    }

    // ─── Helius Webhook ─────────────────────────────────────────

    private async registerHeliusWebhook(): Promise<void> {
        logger.info('📡 Registering Helius webhook...');
        this.webhookManager = new WebhookManager({
            apiKey: this.config.heliusApiKey,
            webhookUrl: `${this.config.webhook.publicUrl}${this.config.webhook.path}`,
            webhookSecret: this.config.webhook.secret,
            accountAddresses: this.config.webhook.accountAddresses,
            transactionTypes: this.config.webhook.transactionTypes,
            cachedWebhookId: this.config.webhook.cachedWebhookId,
        });

        const reg = await this.webhookManager.ensureWebhookRegistered();
        logger.info(`✅ Helius webhook registered: ${reg.webhookId}`);
        logger.info(`💰 Alerting on transactions >= $${this.config.alertThresholdUsd} USD`);

        this.eventBus.publish(new MonitoringStartedEvent({
            programId: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
        }));
        logger.info('🎯 Listening for webhook events...');
    }

    // ─── Keep-Alive ─────────────────────────────────────────────

    private startKeepAlive(): void {
        const url = this.config.webhook.publicUrl;
        if (!url) return;

        const INTERVAL = 600_000; // 10 min
        const healthUrl = `${url}/health`;
        this.keepAliveTimer = setInterval(async () => {
            try { const r = await fetch(healthUrl); logger.debug(`Keep-alive: ${r.status}`); }
            catch (e) { logger.debug('Keep-alive failed (non-fatal):', e); }
        }, INTERVAL);
        logger.info(`🏓 Keep-alive pinger started (every 10min → ${healthUrl})`);
    }

    private stopKeepAlive(): void {
        if (this.keepAliveTimer) { clearInterval(this.keepAliveTimer); this.keepAliveTimer = null; }
    }

    // ─── Buffering ──────────────────────────────────────────────

    private bufferStartupPayloads(payloads: HeliusWebhookPayload[]): void {
        this.pendingPayloads.push(payloads);
        this.startupBufferedBatches++;
        this.startupBufferedTransactions += payloads.length;

        const now = Date.now();
        if (this.startupBufferedBatches === 1 || now - this.lastStartupBufferLogAt >= this.STARTUP_BUFFER_LOG_INTERVAL_MS) {
            logger.info(`📦 Startup queue: ${this.startupBufferedBatches} batch(es), ${this.startupBufferedTransactions} tx waiting`);
            this.lastStartupBufferLogAt = now;
        }
    }

    // ─── Logging / Accessors ────────────────────────────────────

    private logConfiguration(): void {
        logger.info('Configuration:');
        logger.info(`  - Alert threshold: $${this.config.alertThresholdUsd} USD`);
        logger.info(`  - Min alert quality: ${this.config.minAlertQualityScore}/100`);
        logger.info(`  - Min process SOL: ${this.config.webhook.minProcessSol}`);
        logger.info(`  - Webhook URL: ${this.config.webhook.publicUrl}${this.config.webhook.path}`);
        logger.info(`  - Twitter: ${this.config.twitter.enabled}, Telegram: ${this.config.telegram.enabled}`);
        logger.info(`  - Dry run: ${this.config.dryRun}`);
    }

    private logFinalStats(): void {
        const uptimeMin = Math.floor((Date.now() - this.stats.startedAt.getTime()) / 60_000);
        logger.info('📊 Final Stats:');
        logger.info(`  - Uptime: ${uptimeMin}min, Tx: ${this.stats.transactionsProcessed}, Whales: ${this.stats.whalesDetected}`);
        logger.info(`  - Tweets: ${this.stats.tweetsPosted}, Telegram: ${this.stats.telegramMessagesSent}, Errors: ${this.stats.errors}`);
    }

    getStats(): BotStatsDTO { return { ...this.stats }; }
    updateStats(partial: Partial<BotStatsDTO>): void { Object.assign(this.stats, partial); }
    incrementStat(key: keyof Pick<BotStatsDTO, 'transactionsProcessed' | 'whalesDetected' | 'tweetsPosted' | 'telegramMessagesSent' | 'errors'>, amount = 1): void {
        (this.stats[key] as number) += amount;
    }
    isActive(): boolean { return this.isRunning; }
    getWebhookManager(): WebhookManager | null { return this.webhookManager; }
    getWebhookProcessor(): WebhookProcessor | null { return this.webhookProcessor; }

    onSolPriceUpdate(listener: (price: number) => void): void {
        if (this.webhookProcessor) this.webhookProcessor.onPriceUpdate(listener);
    }
}
