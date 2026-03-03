/**
 * Application Service
 * Orchestrates the bot lifecycle and coordinates between use cases.
 *
 * Credit-Saving Architecture:
 *  - Webhook server is always ready to receive (costs nothing).
 *  - Whale wallet addresses are loaded from DB + env and monitored
 *    instead of the entire Jupiter program (drastically fewer events).
 *  - When NO subscribers exist → transactions saved to DB only,
 *    no expensive RPC calls (getWalletPortfolio) → ZERO Helius credits.
 *  - When subscribers exist → full processing with whale detection
 *    and alerts pushed to subscriber chats.
 */

import {
    ITwitterService,
    ITelegramService,
    ISubscriptionRepository,
    IWhaleRepository,
    IEventBus,
} from '../../core/interfaces';
import { ProcessTransactionsUseCase, PostAlertUseCase } from '../../core/use-cases';
import {
    BotStartedEvent,
    BotStoppedEvent,
    MonitoringStartedEvent,
    TransactionReceivedEvent,
    AlertTriggeredEvent,
} from '../../core/events';
import { BotStatsDTO, ParsedTransactionDTO, AppConfig } from '../../shared/types';
import { WebhookServer, WebhookManager, WebhookProcessor, HeliusWebhookPayload } from '../../infrastructure/webhook';
import logger from '../../shared/utils/logger';

export class ApplicationService {
    private isRunning: boolean = false;
    private isReady: boolean = false;
    private webhookServer: WebhookServer | null = null;
    private webhookManager: WebhookManager | null = null;
    private webhookProcessor: WebhookProcessor | null = null;
    private keepAliveTimer: ReturnType<typeof setInterval> | null = null;

    // Buffer incoming webhooks while the app is still initializing
    private pendingPayloads: HeliusWebhookPayload[][] = [];

    // Subscriber cache — avoids DB query on every webhook event
    private subscriberCount: number = 0;
    private lastSubscriberCheck: number = 0;
    private readonly SUBSCRIBER_CHECK_INTERVAL = 60_000; // 60 seconds

    // Track webhook mode
    private webhookMode: 'whales' | 'jupiter' | 'none' = 'none';

    private stats: BotStatsDTO = {
        startedAt: new Date(),
        transactionsProcessed: 0,
        whalesDetected: 0,
        tweetsPosted: 0,
        telegramMessagesSent: 0,
        errors: 0,
    };

    constructor(
        private readonly twitterService: ITwitterService,
        private readonly telegramService: ITelegramService,
        private readonly processTransactionsUseCase: ProcessTransactionsUseCase,
        private readonly postAlertUseCase: PostAlertUseCase,
        private readonly eventBus: IEventBus,
        private readonly config: AppConfig,
        private readonly subscriptionRepository: ISubscriptionRepository,
        private readonly whaleRepository: IWhaleRepository
    ) {
        this.setupEventHandlers();
    }

    // ─── Event Handlers ──────────────────────────────────────────────

    private setupEventHandlers(): void {
        this.eventBus.subscribe<AlertTriggeredEvent>(
            'alert.triggered',
            async (event) => {
                await this.handleAlert(event.payload.transaction);
            }
        );

        this.eventBus.subscribe('alert.tweet_posted', async () => {
            this.stats.tweetsPosted++;
        });

        this.eventBus.subscribe('alert.telegram_sent', async () => {
            this.stats.telegramMessagesSent++;
        });

        this.eventBus.subscribe('error.occurred', async () => {
            this.stats.errors++;
        });
    }

    // ─── Lifecycle ───────────────────────────────────────────────────

    /**
     * Start the HTTP server immediately so Render/Helius can reach us.
     * Call this BEFORE database, Telegram, or any other slow init.
     */
    async startHttpServerEarly(): Promise<void> {
        logger.info(`📡 Starting webhook server early (port: ${this.config.webhook.port}, path: ${this.config.webhook.path})...`);

        this.webhookProcessor = new WebhookProcessor({
            whaleThresholdSol: this.config.whaleThresholdSol,
            whaleThresholdUsd: this.config.whaleThresholdUsd,
            minProcessSol: this.config.webhook.minProcessSol,
            highValueThresholdUsd: this.config.dbSaveThresholdUsd,
        });

        this.webhookServer = new WebhookServer({
            port: this.config.webhook.port,
            path: this.config.webhook.path,
            secret: this.config.webhook.secret,
        });

        // Register handler that buffers payloads until the app is fully ready
        this.webhookServer.onWebhook(async (payloads: HeliusWebhookPayload[]) => {
            if (this.isReady) {
                await this.handleWebhookPayloads(payloads);
            } else {
                // Buffer during startup — process once DB + services are ready
                logger.info(`📦 Buffering ${payloads.length} webhook payload(s) during startup...`);
                this.pendingPayloads.push(payloads);
            }
        });

        await this.webhookServer.start();
        logger.info('✅ HTTP server is up — Helius can reach us now');

        // Start keep-alive self-ping (prevents Render from sleeping)
        this.startKeepAlive();
    }

    /**
     * Adopt the HTTP server, webhook processor, buffered payloads,
     * and keep-alive timer from an early-started ApplicationService instance.
     * This lets the real (fully-initialized) service take over without
     * restarting the HTTP server.
     */
    adoptHttpServer(early: ApplicationService): void {
        this.webhookServer = early.webhookServer;
        this.webhookProcessor = early.webhookProcessor;
        this.keepAliveTimer = early.keepAliveTimer;
        this.pendingPayloads = early.pendingPayloads;

        // Re-register the webhook handler on the existing server
        // so new payloads route to THIS (fully-initialized) instance
        if (this.webhookServer) {
            this.webhookServer.onWebhook(async (payloads: HeliusWebhookPayload[]) => {
                if (this.isReady) {
                    await this.handleWebhookPayloads(payloads);
                } else {
                    logger.info(`📦 Buffering ${payloads.length} webhook payload(s) during startup...`);
                    this.pendingPayloads.push(payloads);
                }
            });
        }

        // Prevent the early instance from stopping resources it no longer owns
        early.webhookServer = null;
        early.webhookProcessor = null;
        early.keepAliveTimer = null;
        early.pendingPayloads = [];

        logger.info('✅ Adopted HTTP server from early bootstrap');
    }

    async start(): Promise<void> {
        logger.info('🐋 Starting Whale Tracker Bot (full init)...');
        this.logConfiguration();

        if (!this.config.webhook.publicUrl) {
            throw new Error('WEBHOOK_PUBLIC_URL is required. Set it in your .env file.');
        }

        try {
            // Verify external services (non-blocking)
            if (this.config.twitter.enabled && !this.config.dryRun) {
                const verified = await this.twitterService.verifyCredentials();
                if (!verified) {
                    logger.warn('Twitter credentials could not be verified');
                }
            }

            if (this.config.telegram.enabled && !this.config.dryRun) {
                await this.telegramService.start();
                const verified = await this.telegramService.verifyBot();
                if (!verified) {
                    logger.warn('Telegram bot could not be verified');
                }
            }

            this.isRunning = true;
            this.stats.startedAt = new Date();
            this.eventBus.publish(new BotStartedEvent({ startedAt: this.stats.startedAt }));

            // Cache initial subscriber count
            await this.refreshSubscriberCount();

            // Register Helius webhook (server is already listening)
            await this.registerHeliusWebhook();

            // Mark app as fully ready
            this.isReady = true;

            // Drain any webhooks that arrived during startup
            if (this.pendingPayloads.length > 0) {
                logger.info(`📦 Draining ${this.pendingPayloads.length} buffered webhook batch(es)...`);
                for (const batch of this.pendingPayloads) {
                    await this.handleWebhookPayloads(batch);
                }
                this.pendingPayloads = [];
            }

            logger.info('✅ Bot started successfully!');
            logger.info(`📊 Active subscribers: ${this.subscriberCount}`);
            if (this.subscriberCount === 0) {
                logger.info('💡 No subscribers yet — webhook events will be saved but no RPC credits consumed.');
                logger.info('💡 Have users send /subscribe to the Telegram bot to start receiving whale alerts.');
            }
        } catch (error) {
            logger.error('Failed to start bot:', error);
            throw error;
        }
    }

    async stop(): Promise<void> {
        logger.info('Stopping Whale Tracker Bot...');
        this.isRunning = false;

        if (this.webhookServer) {
            await this.webhookServer.stop();
        }

        // Stop SOL price updates
        if (this.webhookProcessor) {
            this.webhookProcessor.stopSolPriceUpdates();
        }

        // Stop keep-alive pinger
        this.stopKeepAlive();

        await this.telegramService.stop();

        this.logFinalStats();

        this.eventBus.publish(
            new BotStoppedEvent({
                stoppedAt: new Date(),
                stats: {
                    transactionsProcessed: this.stats.transactionsProcessed,
                    whalesDetected: this.stats.whalesDetected,
                    tweetsPosted: this.stats.tweetsPosted,
                    errors: this.stats.errors,
                },
            })
        );

        logger.info('✅ Bot stopped successfully');
    }

    // ─── Webhook Setup ───────────────────────────────────────────────

    /**
     * Register the Helius webhook. The HTTP server is already listening
     * (started earlier via startHttpServerEarly).
     */
    private async registerHeliusWebhook(): Promise<void> {
        logger.info('📡 Registering Helius webhook...');

        this.webhookManager = new WebhookManager({
            apiKey: this.config.heliusApiKey,
            webhookUrl: `${this.config.webhook.publicUrl}${this.config.webhook.path}`,
            webhookSecret: this.config.webhook.secret,
        });

        // Load whale wallet addresses from DB + env config
        const whaleAddresses = await this.loadWhaleAddresses();

        // Register webhook — prefer whale-wallets mode for credit efficiency
        let registration;
        if (whaleAddresses.length > 0) {
            logger.info(`🐋 Registering whale-wallet webhook with ${whaleAddresses.length} address(es)`);
            registration = await this.webhookManager.ensureWebhookRegistered('whales', whaleAddresses);
            this.webhookMode = 'whales';
        } else {
            logger.info('⚠️ No whale wallets found — using Jupiter program monitoring (discovery mode)');
            logger.info('   Set WHALE_WALLETS_SOL in .env or discover whales to switch to efficient mode.');
            registration = await this.webhookManager.ensureWebhookRegistered('jupiter');
            this.webhookMode = 'jupiter';
        }

        logger.info(`✅ Helius webhook registered: ${registration.webhookId} (mode: ${this.webhookMode})`);

        this.eventBus.publish(
            new MonitoringStartedEvent({
                programId: this.webhookMode === 'jupiter'
                    ? 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'
                    : `${whaleAddresses.length} whale wallets`,
            })
        );

        logger.info('🎯 Listening for webhook events...');
    }

    // ─── Keep-Alive ──────────────────────────────────────────────────

    /**
     * Self-ping the /health endpoint every 10 minutes to prevent
     * Render (and similar PaaS) from spinning down the service.
     */
    private startKeepAlive(): void {
        const publicUrl = this.config.webhook.publicUrl;
        if (!publicUrl) return;

        const KEEP_ALIVE_INTERVAL = 10 * 60 * 1000; // 10 minutes
        const healthUrl = `${publicUrl}/health`;

        this.keepAliveTimer = setInterval(async () => {
            try {
                const res = await fetch(healthUrl);
                logger.debug(`Keep-alive ping: ${res.status}`);
            } catch (error) {
                logger.debug('Keep-alive ping failed (non-fatal):', error);
            }
        }, KEEP_ALIVE_INTERVAL);

        logger.info(`🏓 Keep-alive pinger started (every ${KEEP_ALIVE_INTERVAL / 60000}min → ${healthUrl})`);
    }

    private stopKeepAlive(): void {
        if (this.keepAliveTimer) {
            clearInterval(this.keepAliveTimer);
            this.keepAliveTimer = null;
        }
    }

    // ─── Whale Address Management ────────────────────────────────────

    /**
     * Load whale addresses from both DB and env configuration.
     */
    private async loadWhaleAddresses(): Promise<string[]> {
        const addresses = new Set<string>();

        // 1. From env config
        if (this.config.whaleWalletsSol && this.config.whaleWalletsSol.length > 0) {
            for (const addr of this.config.whaleWalletsSol) {
                addresses.add(addr);
            }
            logger.info(`  📋 Loaded ${this.config.whaleWalletsSol.length} whale address(es) from env`);
        }

        // 2. From database (tracked whales)
        try {
            const dbWhales = await this.whaleRepository.findAll(true); // only tracked
            for (const whale of dbWhales) {
                addresses.add(whale.address);
            }
            if (dbWhales.length > 0) {
                logger.info(`  📋 Loaded ${dbWhales.length} whale address(es) from database`);
            }
        } catch (error) {
            logger.warn('Failed to load whale addresses from DB:', error);
        }

        return Array.from(addresses);
    }

    /**
     * Add newly discovered whale address to the webhook for future monitoring.
     */
    private async addWhaleToWebhook(address: string): Promise<void> {
        if (!this.webhookManager || this.webhookMode !== 'whales') return;

        try {
            await this.webhookManager.addAddressesToWebhook([address]);
        } catch (error) {
            logger.warn(`Failed to add whale ${address} to webhook:`, error);
        }
    }

    // ─── Subscriber Management ───────────────────────────────────────

    /**
     * Cached check for active subscribers. Refreshes every 60 seconds.
     * Avoids a DB query on every single webhook event.
     */
    private async hasActiveSubscribers(): Promise<boolean> {
        const now = Date.now();
        if (now - this.lastSubscriberCheck > this.SUBSCRIBER_CHECK_INTERVAL) {
            await this.refreshSubscriberCount();
        }
        return this.subscriberCount > 0;
    }

    private async refreshSubscriberCount(): Promise<void> {
        try {
            const subs = await this.subscriptionRepository.findAllActive();
            this.subscriberCount = subs.length;
            this.lastSubscriberCheck = Date.now();
        } catch (error) {
            logger.warn('Failed to check subscriber count:', error);
            // Keep previous count on error
        }
    }

    /**
     * Invalidate subscriber cache (called when someone subscribes/unsubscribes).
     */
    invalidateSubscriberCache(): void {
        this.lastSubscriberCheck = 0;
    }

    // ─── Webhook Processing ──────────────────────────────────────────

    private async handleWebhookPayloads(payloads: HeliusWebhookPayload[]): Promise<void> {
        if (!this.isRunning || !this.webhookProcessor) return;

        try {
            const transactions = this.webhookProcessor.processWebhookPayloads(payloads);

            if (transactions.length === 0) {
                return;
            }

            const hasSubscribers = await this.hasActiveSubscribers();

            if (!hasSubscribers) {
                logger.debug(`📥 Received ${transactions.length} tx(s) — no subscribers, saving to DB only (0 credits)`);
            } else {
                logger.info(`📊 Processing ${transactions.length} transaction(s) from webhook (${this.subscriberCount} subscriber(s))`);
            }

            this.eventBus.publish(new TransactionReceivedEvent({ transactions }));

            const result = await this.processTransactionsUseCase.execute({
                transactions,
                hasSubscribers,
            });

            this.stats.transactionsProcessed += result.totalProcessed;
            this.stats.whalesDetected += result.newWhales.length;

            if (result.newWhales.length > 0) {
                logger.info(`🐋 ${result.newWhales.length} new whale(s) detected!`);
                for (const address of result.newWhales) {
                    logger.info(`  → ${address}`);
                    // Dynamically add new whale to webhook for future monitoring
                    await this.addWhaleToWebhook(address);
                }
            }
        } catch (error) {
            this.stats.errors++;
            logger.error('Error processing webhook payloads:', error);
        }
    }

    // ─── Alert Handling ──────────────────────────────────────────────

    private async handleAlert(transaction: ParsedTransactionDTO): Promise<void> {
        const channels: ('twitter' | 'telegram')[] = [];

        if (this.config.twitter.enabled) {
            channels.push('twitter');
        }

        if (this.config.telegram.enabled && this.telegramService.isReady()) {
            channels.push('telegram');
        }

        if (channels.length === 0) {
            logger.debug('No notification channels enabled');
            return;
        }

        await this.postAlertUseCase.execute({ transaction, channels });
    }

    // ─── Logging ─────────────────────────────────────────────────────

    private logConfiguration(): void {
        logger.info('Configuration:');
        logger.info(`  - Whale threshold: ${this.config.whaleThresholdSol} SOL / \$${this.config.whaleThresholdUsd} USD`);
        logger.info(`  - Min process SOL: ${this.config.webhook.minProcessSol} SOL`);
        logger.info(`  - DB save threshold: \$${this.config.dbSaveThresholdUsd} USD`);
        logger.info(`  - Webhook URL: ${this.config.webhook.publicUrl}${this.config.webhook.path}`);
        logger.info(`  - Twitter enabled: ${this.config.twitter.enabled}`);
        logger.info(`  - Telegram enabled: ${this.config.telegram.enabled}`);
        logger.info(`  - Dry run mode: ${this.config.dryRun}`);
        logger.info(`  - Whale wallets (env): ${this.config.whaleWalletsSol.length}`);
    }

    private logFinalStats(): void {
        const uptime = Date.now() - this.stats.startedAt.getTime();
        const uptimeMinutes = Math.floor(uptime / 60000);

        logger.info('📊 Final Statistics:');
        logger.info(`  - Uptime: ${uptimeMinutes} minutes`);
        logger.info(`  - Transactions processed: ${this.stats.transactionsProcessed}`);
        logger.info(`  - Whales detected: ${this.stats.whalesDetected}`);
        logger.info(`  - Tweets posted: ${this.stats.tweetsPosted}`);
        logger.info(`  - Telegram messages: ${this.stats.telegramMessagesSent}`);
        logger.info(`  - Errors: ${this.stats.errors}`);
        logger.info(`  - Webhook mode: ${this.webhookMode}`);
    }

    // ─── Public Accessors ────────────────────────────────────────────

    getStats(): BotStatsDTO {
        return { ...this.stats };
    }

    isActive(): boolean {
        return this.isRunning;
    }

    getWebhookManager(): WebhookManager | null {
        return this.webhookManager;
    }

    getWebhookMode(): string {
        return this.webhookMode;
    }

    getSubscriberCount(): number {
        return this.subscriberCount;
    }
}
