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
import {
    BotStatsDTO,
    ParsedTransactionDTO,
    AppConfig,
    SignalDirection,
    SubscriptionEntity,
    TradingSignalDTO,
} from '../../shared/types';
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
    private startupBufferedBatches: number = 0;
    private startupBufferedTransactions: number = 0;
    private lastStartupBufferLogAt: number = 0;
    private readonly STARTUP_BUFFER_LOG_INTERVAL_MS = 15_000;

    // Subscriber cache — avoids DB query on every webhook event
    private subscriberCount: number = 0;
    private lastSubscriberCheck: number = 0;
    private readonly SUBSCRIBER_CHECK_INTERVAL = 60_000; // 60 seconds

    // Directional signal engine (webhook-flow based)
    private signalBuffer: ParsedTransactionDTO[] = [];
    private lastSignalAt: number = 0;
    private lastSignalDirection: SignalDirection | null = null;
    private readonly SIGNAL_WINDOW_MS = 20 * 60 * 1000; // 20 minutes
    private readonly SIGNAL_MIN_SAMPLE_SIZE = 10;
    private readonly SIGNAL_MIN_DIRECTIONAL_VOLUME_USD = 300_000;
    private readonly SIGNAL_MIN_CONFIDENCE = 62;
    private readonly SIGNAL_REVERSAL_CONFIDENCE = 78;
    private readonly SIGNAL_COOLDOWN_MS = 8 * 60 * 1000; // 8 minutes
    private readonly SIGNAL_WHALE_USD = 1_000_000;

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
                this.bufferStartupPayloads(payloads);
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
        this.startupBufferedBatches = early.startupBufferedBatches;
        this.startupBufferedTransactions = early.startupBufferedTransactions;
        this.lastStartupBufferLogAt = early.lastStartupBufferLogAt;

        // Re-register the webhook handler on the existing server
        // so new payloads route to THIS (fully-initialized) instance
        if (this.webhookServer) {
            this.webhookServer.onWebhook(async (payloads: HeliusWebhookPayload[]) => {
                if (this.isReady) {
                    await this.handleWebhookPayloads(payloads);
                } else {
                    this.bufferStartupPayloads(payloads);
                }
            });
        }

        // Prevent the early instance from stopping resources it no longer owns
        early.webhookServer = null;
        early.webhookProcessor = null;
        early.keepAliveTimer = null;
        early.pendingPayloads = [];
        early.startupBufferedBatches = 0;
        early.startupBufferedTransactions = 0;
        early.lastStartupBufferLogAt = 0;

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
                const bufferedBatchCount = this.pendingPayloads.length;
                const bufferedTxCount = this.pendingPayloads.reduce(
                    (total, batch) => total + batch.length,
                    0
                );
                const drainStart = Date.now();

                logger.info(
                    `📦 Startup queue ready: draining ${bufferedBatchCount} batch(es), ${bufferedTxCount} tx`
                );

                for (const batch of this.pendingPayloads) {
                    await this.handleWebhookPayloads(batch);
                }

                const drainDurationMs = Date.now() - drainStart;
                logger.info(`✅ Startup queue drained in ${drainDurationMs}ms`);

                this.pendingPayloads = [];
                this.startupBufferedBatches = 0;
                this.startupBufferedTransactions = 0;
                this.lastStartupBufferLogAt = 0;
            }

            logger.info('✅ Bot started successfully!');
            logger.info(`📊 Alert-eligible subscribers: ${this.subscriberCount}`);
            if (this.subscriberCount === 0) {
                logger.info('💡 No subscribers yet — webhook events will still arrive, but alerts are disabled.');
                logger.info('💡 Have users send /subscribe and activate plan access to start receiving whale alerts.');
            }
        } catch (error) {
            logger.error('Failed to start bot:', error);
            throw error;
        }
    }

    private bufferStartupPayloads(payloads: HeliusWebhookPayload[]): void {
        this.pendingPayloads.push(payloads);
        this.startupBufferedBatches += 1;
        this.startupBufferedTransactions += payloads.length;

        const now = Date.now();
        const shouldLog =
            this.startupBufferedBatches === 1
            || now - this.lastStartupBufferLogAt >= this.STARTUP_BUFFER_LOG_INTERVAL_MS;

        if (!shouldLog) {
            return;
        }

        logger.info(
            `📦 Startup queue: ${this.startupBufferedBatches} batch(es), ${this.startupBufferedTransactions} tx waiting for full init`
        );

        this.lastStartupBufferLogAt = now;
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
            this.subscriberCount = subs.filter((sub) => this.hasAlertAccess(sub)).length;
            this.lastSubscriberCheck = Date.now();
        } catch (error) {
            logger.warn('Failed to check subscriber count:', error);
            // Keep previous count on error
        }
    }

    private hasAlertAccess(subscription: SubscriptionEntity): boolean {
        if (!subscription.isActive) {
            return false;
        }

        const now = Date.now();

        const isPaidActive =
            subscription.isPaid
            && !!subscription.paidUntil
            && subscription.paidUntil.getTime() > now;

        const isTrialActive =
            !!subscription.trialEndsAt
            && subscription.trialEndsAt.getTime() > now;

        return isPaidActive || isTrialActive;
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
                logger.debug(`📥 Received ${transactions.length} tx(s) — no subscribers, saving to DB only`);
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

            if (hasSubscribers && this.config.telegram.enabled && this.telegramService.isReady()) {
                await this.publishDirectionalSignal(transactions);
            }
        } catch (error) {
            this.stats.errors++;
            logger.error('Error processing webhook payloads:', error);
        }
    }

    private async publishDirectionalSignal(transactions: ParsedTransactionDTO[]): Promise<void> {
        const signal = this.buildDirectionalSignal(transactions);
        if (!signal) {
            return;
        }

        const result = await this.telegramService.sendTradingSignal(signal);
        if (result.success) {
            logger.info(
                `📡 ${signal.direction} signal published (confidence=${signal.confidenceScore}, samples=${signal.sampleSize})`
            );
            return;
        }

        logger.warn(`Failed to publish ${signal.direction} signal:`, result.error);
    }

    private buildDirectionalSignal(transactions: ParsedTransactionDTO[]): TradingSignalDTO | null {
        const now = Date.now();

        for (const transaction of transactions) {
            if (transaction.type === 'BUY' || transaction.type === 'SELL') {
                this.signalBuffer.push(transaction);
            }
        }

        this.signalBuffer = this.signalBuffer.filter((tx) => now - tx.timestamp.getTime() <= this.SIGNAL_WINDOW_MS);

        const directionalTransactions = this.signalBuffer;
        if (directionalTransactions.length < this.SIGNAL_MIN_SAMPLE_SIZE) {
            return null;
        }

        let buyFlowUsd = 0;
        let sellFlowUsd = 0;
        let buyCount = 0;
        let sellCount = 0;
        let whaleCount = 0;

        for (const transaction of directionalTransactions) {
            const weightedFlow = transaction.amountUsd * this.getDirectionalWeight(transaction);

            if (transaction.type === 'BUY') {
                buyFlowUsd += weightedFlow;
                buyCount++;
            } else {
                sellFlowUsd += weightedFlow;
                sellCount++;
            }

            if (transaction.amountUsd >= this.SIGNAL_WHALE_USD) {
                whaleCount++;
            }
        }

        const totalDirectionalFlow = buyFlowUsd + sellFlowUsd;
        if (totalDirectionalFlow < this.SIGNAL_MIN_DIRECTIONAL_VOLUME_USD) {
            return null;
        }

        const netFlowUsd = buyFlowUsd - sellFlowUsd;
        const direction: SignalDirection = netFlowUsd > 0 ? 'BUY' : 'SELL';
        const flowStrength = Math.abs(netFlowUsd) / totalDirectionalFlow;

        const recentTransactions = directionalTransactions.slice(-Math.min(10, directionalTransactions.length));
        let recentBuyUsd = 0;
        let recentSellUsd = 0;
        for (const tx of recentTransactions) {
            if (tx.type === 'BUY') {
                recentBuyUsd += tx.amountUsd;
            } else {
                recentSellUsd += tx.amountUsd;
            }
        }

        const recentTotalUsd = recentBuyUsd + recentSellUsd;
        const recentBias = recentTotalUsd > 0
            ? Math.abs(recentBuyUsd - recentSellUsd) / recentTotalUsd
            : 0;

        const countTotal = buyCount + sellCount;
        const countBias = countTotal > 0 ? Math.abs(buyCount - sellCount) / countTotal : 0;
        const whaleSupport = Math.min(1, whaleCount / 3);

        let confidenceScore = Math.round(
            (flowStrength * 60)
            + (recentBias * 20)
            + (countBias * 10)
            + (whaleSupport * 10)
        );
        confidenceScore = Math.max(0, Math.min(100, confidenceScore));

        if (confidenceScore < this.SIGNAL_MIN_CONFIDENCE) {
            return null;
        }

        const inCooldown = now - this.lastSignalAt < this.SIGNAL_COOLDOWN_MS;
        const directionChanged = this.lastSignalDirection !== direction;

        if (inCooldown && !directionChanged) {
            return null;
        }

        if (inCooldown && directionChanged && confidenceScore < this.SIGNAL_REVERSAL_CONFIDENCE) {
            return null;
        }

        this.lastSignalAt = now;
        this.lastSignalDirection = direction;

        const reasons: string[] = [
            `${buyCount} buy vs ${sellCount} sell transactions in last ${Math.round(this.SIGNAL_WINDOW_MS / 60000)}m`,
            `Weighted flow: ${Math.round(buyFlowUsd).toLocaleString('en-US')} USD buy vs ${Math.round(sellFlowUsd).toLocaleString('en-US')} USD sell`,
            `${direction === 'BUY' ? 'Upside' : 'Downside'} pressure ${Math.round(flowStrength * 100)}%`,
        ];

        if (whaleCount > 0) {
            reasons.push(`${whaleCount} whale-sized transaction(s) included in trend`);
        }

        if (recentTransactions.length > 0) {
            reasons.push(`Recent momentum bias ${Math.round(recentBias * 100)}%`);
        }

        return {
            direction,
            confidenceScore,
            buyFlowUsd,
            sellFlowUsd,
            netFlowUsd,
            sampleSize: directionalTransactions.length,
            windowMinutes: Math.round(this.SIGNAL_WINDOW_MS / 60000),
            reasons,
            generatedAt: new Date(now),
        };
    }

    private getDirectionalWeight(transaction: ParsedTransactionDTO): number {
        let weight = 1;

        if (transaction.amountUsd >= this.SIGNAL_WHALE_USD) {
            weight += 0.5;
        } else if (transaction.amountUsd >= 250_000) {
            weight += 0.25;
        }

        if (transaction.alertMetadata?.confidenceScore) {
            weight += Math.min(0.2, transaction.alertMetadata.confidenceScore / 500);
        }

        return weight;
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
        logger.info(`  - Minimum alert quality: ${this.config.minAlertQualityScore}/100`);
        logger.info(
            `  - Signal engine: ${Math.round(this.SIGNAL_WINDOW_MS / 60000)}m window, min ${this.SIGNAL_MIN_SAMPLE_SIZE} tx, confidence >= ${this.SIGNAL_MIN_CONFIDENCE}`
        );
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
