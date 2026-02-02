/**
 * Application Service
 * Orchestrates the bot lifecycle and coordinates between use cases
 * Uses Helius webhooks for transaction notifications (cost-efficient)
 */

import {
    ITwitterService,
    ITelegramService,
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
    private webhookServer: WebhookServer | null = null;
    private webhookManager: WebhookManager | null = null;
    private webhookProcessor: WebhookProcessor | null = null;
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
        private readonly config: AppConfig
    ) {
        this.setupEventHandlers();
    }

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

    async start(): Promise<void> {
        logger.info('🐋 Starting Whale Tracker Bot...');
        this.logConfiguration();

        if (!this.config.webhook.publicUrl) {
            throw new Error('WEBHOOK_PUBLIC_URL is required. Set it in your .env file.');
        }

        try {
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

            await this.startWebhookServer();

            logger.info('✅ Bot started successfully!');
        } catch (error) {
            logger.error('Failed to start bot:', error);
            throw error;
        }
    }

    private async startWebhookServer(): Promise<void> {
        logger.info('📡 Starting webhook server...');

        this.webhookProcessor = new WebhookProcessor({
            whaleThresholdSol: this.config.whaleThresholdSol,
            whaleThresholdUsd: this.config.whaleThresholdUsd,
        });

        this.webhookServer = new WebhookServer({
            port: this.config.webhook.port,
            path: this.config.webhook.path,
            secret: this.config.webhook.secret,
        });

        this.webhookServer.onWebhook(async (payloads: HeliusWebhookPayload[]) => {
            await this.handleWebhookPayloads(payloads);
        });

        await this.webhookServer.start();

        this.webhookManager = new WebhookManager({
            apiKey: this.config.heliusApiKey,
            webhookUrl: `${this.config.webhook.publicUrl}${this.config.webhook.path}`,
            webhookSecret: this.config.webhook.secret,
        });

        const registration = await this.webhookManager.ensureWebhookRegistered('jupiter');
        logger.info(`✅ Helius webhook registered: ${registration.webhookId}`);

        this.eventBus.publish(
            new MonitoringStartedEvent({
                programId: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
            })
        );

        logger.info('🎯 Listening for webhook events...');
    }

    private async handleWebhookPayloads(payloads: HeliusWebhookPayload[]): Promise<void> {
        if (!this.isRunning || !this.webhookProcessor) return;

        try {
            const transactions = this.webhookProcessor.processWebhookPayloads(payloads);

            if (transactions.length === 0) {
                return;
            }

            logger.info(`📊 Processing ${transactions.length} transaction(s) from webhook`);

            this.eventBus.publish(new TransactionReceivedEvent({ transactions }));

            const result = await this.processTransactionsUseCase.execute({
                transactions,
            });

            this.stats.transactionsProcessed += result.totalProcessed;
            this.stats.whalesDetected += result.newWhales.length;

            if (result.newWhales.length > 0) {
                logger.info(`🐋 ${result.newWhales.length} new whale(s) detected!`);
                for (const address of result.newWhales) {
                    logger.info(`  → ${address}`);
                }
            }
        } catch (error) {
            this.stats.errors++;
            logger.error('Error processing webhook payloads:', error);
        }
    }

    async stop(): Promise<void> {
        logger.info('Stopping Whale Tracker Bot...');
        this.isRunning = false;

        if (this.webhookServer) {
            await this.webhookServer.stop();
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

    private logConfiguration(): void {
        logger.info('Configuration:');
        logger.info(`  - Whale threshold: ${this.config.whaleThresholdSol} SOL / \$${this.config.whaleThresholdUsd} USD`);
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

    getStats(): BotStatsDTO {
        return { ...this.stats };
    }

    isActive(): boolean {
        return this.isRunning;
    }

    getWebhookManager(): WebhookManager | null {
        return this.webhookManager;
    }
}
