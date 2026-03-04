/**
 * Webhook Orchestrator Service
 *
 * Receives raw Helius webhook payloads, parses them through
 * WebhookProcessor, delegates business-logic to use cases,
 * manages subscriber cache, and triggers the signal engine.
 *
 * Extracted from the old ApplicationService God class.
 */

import {
    IEventBus,
    ISubscriptionRepository,
    ITwitterService,
    ITelegramService,
} from '../../domain/ports';
import {
    TransactionReceivedEvent,
    AlertTriggeredEvent,
} from '../../domain/events';
import { hasAlertAccess } from '../../domain/services/subscription-access.service';
import { ProcessTransactionsUseCase } from '../use-cases/process-transactions.use-case';
import { PostAlertUseCase } from '../use-cases/post-alert.use-case';
import { SignalEngineService } from './signal-engine.service';
import { AppLifecycleService } from './app-lifecycle.service';
import {
    AppConfig,
    ParsedTransactionDTO,
} from '../../shared/types';
import { HeliusWebhookPayload } from '../../infrastructure/webhook';
import logger from '../../shared/utils/logger';

export class WebhookOrchestratorService {
    // Subscriber cache
    private subscriberCount = 0;
    private lastSubscriberCheck = 0;
    private readonly SUBSCRIBER_CHECK_INTERVAL = 60_000;

    constructor(
        private readonly processTransactions: ProcessTransactionsUseCase,
        private readonly postAlert: PostAlertUseCase,
        private readonly signalEngine: SignalEngineService,
        private readonly lifecycle: AppLifecycleService,
        private readonly eventBus: IEventBus,
        _twitterService: ITwitterService,
        private readonly telegramService: ITelegramService,
        private readonly subscriptionRepository: ISubscriptionRepository,
        private readonly config: AppConfig,
    ) {
        this.setupEventHandlers();
    }

    /**
     * Wire up event-bus listeners that track stats.
     */
    private setupEventHandlers(): void {
        this.eventBus.subscribe<AlertTriggeredEvent>('alert.triggered', async (event) => {
            await this.handleAlert(event.payload.transaction);
        });
        this.eventBus.subscribe('alert.tweet_posted', async () => { this.lifecycle.incrementStat('tweetsPosted'); });
        this.eventBus.subscribe('alert.telegram_sent', async () => { this.lifecycle.incrementStat('telegramMessagesSent'); });
        this.eventBus.subscribe('error.occurred', async () => { this.lifecycle.incrementStat('errors'); });
    }

    /**
     * Main entry point for raw Helius payloads.
     */
    async handleWebhookPayloads(payloads: HeliusWebhookPayload[]): Promise<void> {
        if (!this.lifecycle.isActive()) return;
        const processor = this.lifecycle.getWebhookProcessor();
        if (!processor) return;

        try {
            const transactions = processor.processWebhookPayloads(payloads);
            if (transactions.length === 0) return;

            const hasSubscribers = await this.hasActiveSubscribers();
            if (!hasSubscribers) {
                logger.debug(`📥 Received ${transactions.length} tx(s) — no subscribers, saving to DB only`);
            } else {
                logger.info(`📊 Processing ${transactions.length} tx(s) from webhook (${this.subscriberCount} subscriber(s))`);
            }

            this.eventBus.publish(new TransactionReceivedEvent({ transactions }));

            const result = await this.processTransactions.execute({ transactions, hasSubscribers });
            this.lifecycle.incrementStat('transactionsProcessed', result.totalProcessed);
            this.lifecycle.incrementStat('whalesDetected', result.newWhales.length);

            if (hasSubscribers && this.config.telegram.enabled && this.telegramService.isReady()) {
                await this.signalEngine.processTransactions(transactions);
            }
        } catch (error) {
            this.lifecycle.incrementStat('errors');
            logger.error('Error processing webhook payloads:', error);
        }
    }

    // ─── Alert Handling ─────────────────────────────────────────

    private async handleAlert(transaction: ParsedTransactionDTO): Promise<void> {
        const channels: ('twitter' | 'telegram')[] = [];
        if (this.config.twitter.enabled) channels.push('twitter');
        if (this.config.telegram.enabled && this.telegramService.isReady()) channels.push('telegram');
        if (channels.length === 0) return;

        await this.postAlert.execute({ transaction, channels });
    }

    // ─── Subscriber Cache ───────────────────────────────────────

    private async hasActiveSubscribers(): Promise<boolean> {
        if (Date.now() - this.lastSubscriberCheck > this.SUBSCRIBER_CHECK_INTERVAL) {
            await this.refreshSubscriberCount();
        }
        return this.subscriberCount > 0;
    }

    async refreshSubscriberCount(): Promise<void> {
        try {
            const subs = await this.subscriptionRepository.findAllActive();
            this.subscriberCount = subs.filter((s) => hasAlertAccess(s)).length;
            this.lastSubscriberCheck = Date.now();
        } catch (error) {
            logger.warn('Failed to check subscriber count:', error);
        }
    }

    invalidateSubscriberCache(): void {
        this.lastSubscriberCheck = 0;
    }

    getSubscriberCount(): number {
        return this.subscriberCount;
    }
}
