/**
 * Application Service
 * Orchestrates the bot lifecycle and coordinates between use cases.
 *
 * Architecture:
 *  - Monitors Helius webhook streams with configurable source filters.
 *  - Filters transactions by USD value (default >= $5,000).
 *  - When NO subscribers exist → transactions saved to DB only.
 *  - When subscribers exist → full processing with alerts pushed
 *    to subscriber chats.
 */

import {
    ITwitterService,
    ITelegramService,
    ISubscriptionRepository,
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
import { HumanTransactionFilterService } from './human-transaction-filter.service';
import { RedisHumanTransactionFilterStore } from '../../infrastructure/cache';
import logger from '../../shared/utils/logger';

export class ApplicationService {
    private isRunning: boolean = false;
    private isReady: boolean = false;
    private webhookServer: WebhookServer | null = null;
    private webhookManager: WebhookManager | null = null;
    private webhookProcessor: WebhookProcessor | null = null;
    private humanTransactionFilter: HumanTransactionFilterService;
    private redisHumanFilterStore: RedisHumanTransactionFilterStore | null = null;
    private keepAliveTimer: ReturnType<typeof setInterval> | null = null;

    // Buffer incoming webhooks while the app is still initializing
    private pendingPayloads: HeliusWebhookPayload[][] = [];

    // Subscriber cache — avoids DB query on every webhook event
    private subscriberCount: number = 0;
    private lastSubscriberCheck: number = 0;
    private readonly SUBSCRIBER_CHECK_INTERVAL = 60_000; // 60 seconds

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
        private readonly subscriptionRepository: ISubscriptionRepository
    ) {
        if (this.config.redis.enabled) {
            this.redisHumanFilterStore = new RedisHumanTransactionFilterStore(this.config.redis);
        }

        this.humanTransactionFilter = new HumanTransactionFilterService(
            this.config.antiBot,
            this.redisHumanFilterStore || undefined
        );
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
            minProcessUsd: this.config.webhook.minProcessUsd,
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

            if (this.redisHumanFilterStore) {
                const redisConnected = await this.redisHumanFilterStore.connect();
                if (!redisConnected) {
                    logger.warn('Redis anti-bot store unavailable — using in-memory fallback');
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
                logger.info('💡 No subscribers yet — webhook events will still arrive, but alerts are disabled.');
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

        if (this.redisHumanFilterStore) {
            await this.redisHumanFilterStore.disconnect();
        }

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
            accountAddresses: this.config.webhook.accountAddresses,
            transactionTypes: this.config.webhook.transactionTypes,
        });

        // Monitor according to configured source-side filters
        const registration = await this.webhookManager.ensureWebhookRegistered();

        logger.info(`✅ Helius webhook registered: ${registration.webhookId}`);
        logger.info(`💰 Alerting on transactions >= $${this.config.alertThresholdUsd} USD`);

        this.eventBus.publish(
            new MonitoringStartedEvent({
                programId: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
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

            const humanTransactions = await this.filterHumanTransactions(transactions);
            if (humanTransactions.length === 0) {
                logger.debug('🤖 All transactions in this batch were classified as likely bot activity');
                return;
            }

            const hasSubscribers = await this.hasActiveSubscribers();

            if (!hasSubscribers) {
                logger.debug(`📥 Received ${humanTransactions.length} human-like tx(s) — no subscribers, saving to DB only`);
            } else {
                logger.info(`📊 Processing ${humanTransactions.length} human-like transaction(s) from webhook (${this.subscriberCount} subscriber(s))`);
            }

            this.eventBus.publish(new TransactionReceivedEvent({ transactions: humanTransactions }));

            const result = await this.processTransactionsUseCase.execute({
                transactions: humanTransactions,
                hasSubscribers,
            });

            this.stats.transactionsProcessed += result.totalProcessed;
            this.stats.whalesDetected += result.newWhales.length;
        } catch (error) {
            this.stats.errors++;
            logger.error('Error processing webhook payloads:', error);
        }
    }

    private async filterHumanTransactions(transactions: ParsedTransactionDTO[]): Promise<ParsedTransactionDTO[]> {
        if (!this.config.antiBot.enabled) {
            return transactions;
        }

        const humanTransactions: ParsedTransactionDTO[] = [];
        let droppedAsBot = 0;
        let droppedBotScoreTotal = 0;

        for (const transaction of transactions) {
            const decision = await this.humanTransactionFilter.evaluateTransaction(transaction);

            if (decision.isHuman) {
                humanTransactions.push(transaction);
                continue;
            }

            droppedAsBot++;
            droppedBotScoreTotal += decision.botScore;
        }

        if (droppedAsBot > 0) {
            const avgBotScore = droppedBotScoreTotal / droppedAsBot;
            logger.info(
                `🤖 Anti-bot filter dropped ${droppedAsBot}/${transactions.length} tx(s) as likely automated (avg score ${avgBotScore.toFixed(1)})`
            );
        }

        return humanTransactions;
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
        logger.info(`  - Alert threshold: \$${this.config.alertThresholdUsd} USD`);
        logger.info(`  - Min process SOL: ${this.config.webhook.minProcessSol} SOL`);
        logger.info(`  - Min process USD: \$${this.config.webhook.minProcessUsd ?? 0} USD`);
        logger.info(`  - DB save threshold: \$${this.config.dbSaveThresholdUsd} USD`);
        logger.info(`  - Webhook tx types: ${this.config.webhook.transactionTypes.join(', ')}`);
        logger.info(
            `  - Webhook monitored addresses: ${this.config.webhook.accountAddresses.length > 0
                ? this.config.webhook.accountAddresses.length
                : 'default (Jupiter program)'
            }`
        );
        logger.info(`  - Anti-bot filtering: ${this.config.antiBot.enabled}`);
        logger.info(`  - Anti-bot score threshold: ${this.config.antiBot.scoreThreshold}`);
        logger.info(`  - Anti-bot minimum samples: ${this.config.antiBot.minSamples}`);
        logger.info(`  - Anti-bot rolling window: ${this.config.antiBot.windowMinutes} minutes`);
        logger.info(`  - Redis state store: ${this.config.redis.enabled}`);
        if (this.config.redis.enabled) {
            logger.info(`  - Redis URL configured: ${Boolean(this.config.redis.url)}`);
            logger.info(`  - Redis key prefix: ${this.config.redis.keyPrefix}`);
        }
        logger.info(`  - Webhook URL: ${this.config.webhook.publicUrl}${this.config.webhook.path}`);
        logger.info(`  - Twitter enabled: ${this.config.twitter.enabled}`);
        logger.info(`  - Telegram enabled: ${this.config.telegram.enabled}`);
        logger.info(`  - Dry run mode: ${this.config.dryRun}`);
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

    getSubscriberCount(): number {
        return this.subscriberCount;
    }
}
