/**
 * Telegram Service Implementation
 * Implements ITelegramService interface
 */

import Bottleneck from 'bottleneck';
import TelegramBot from 'node-telegram-bot-api';
import { ITelegramService, ISubscriptionRepository, TelegramMessageOptions } from '../../core/interfaces';
import { ITweetGenerator } from '../../core/interfaces';
import {
    ParsedTransactionDTO,
    Result,
    ok,
    err,
    TelegramConfig,
} from '../../shared/types';
import { TelegramApiError } from '../../shared/errors';
import logger from '../../shared/utils/logger';
import { getSolscanTxUrl } from '../../shared/utils';

export interface TelegramServiceConfig extends TelegramConfig {
    dryRun?: boolean;
    rateLimit?: {
        minTime: number;
        maxConcurrent: number;
    };
}

export class TelegramService implements ITelegramService {
    private bot: TelegramBot | null = null;
    private limiter: Bottleneck;
    private enabled: boolean;
    private dryRun: boolean;
    private defaultChatId: string;
    private ready: boolean = false;

    constructor(
        config: TelegramServiceConfig,
        private readonly subscriptionRepository: ISubscriptionRepository,
        private readonly tweetGenerator: ITweetGenerator
    ) {
        this.enabled = config.enabled;
        this.dryRun = config.dryRun ?? false;
        this.defaultChatId = config.chatId;

        this.limiter = new Bottleneck({
            minTime: config.rateLimit?.minTime ?? 1000,
            maxConcurrent: config.rateLimit?.maxConcurrent ?? 1,
        });

        if (this.enabled && !this.dryRun && config.botToken) {
            this.initializeBot(config.botToken);
        } else {
            logger.info(
                `Telegram service initialized (enabled: ${this.enabled}, dryRun: ${this.dryRun})`
            );
        }
    }

    private initializeBot(token: string): void {
        try {
            // Initialize without polling - polling will be started via start()
            this.bot = new TelegramBot(token);
            this.ready = true;
            logger.info('✅ Telegram bot initialized');
        } catch (error) {
            logger.error('Failed to initialize Telegram bot:', error);
            this.enabled = false;
        }
    }

    async start(): Promise<void> {
        if (!this.bot) {
            throw new TelegramApiError('Telegram bot not initialized');
        }

        try {
            // Start polling
            await this.bot.startPolling();
            logger.info('✅ Telegram bot started polling');
        } catch (error) {
            logger.error('Failed to start Telegram polling:', error);
            throw new TelegramApiError(`Failed to start polling: ${error}`);
        }
    }

    async stop(): Promise<void> {
        if (this.bot) {
            await this.bot.stopPolling();
            logger.info('Telegram bot stopped');
        }
    }

    async sendMessage(
        chatId: string,
        text: string,
        options?: TelegramMessageOptions
    ): Promise<Result<string>> {
        return this.limiter.schedule(async () => {
            try {
                if (this.dryRun) {
                    logger.info(`[DRY RUN] Would send to ${chatId}:\n${text}`);
                    return ok('dry-run-message-id');
                }

                if (!this.enabled || !this.bot) {
                    return err(new TelegramApiError('Telegram is disabled or not initialized'));
                }

                const message = await this.bot.sendMessage(chatId, text, {
                    parse_mode: options?.parseMode,
                    reply_markup: options?.replyMarkup as any,
                });

                return ok(String(message.message_id));
            } catch (error) {
                logger.error('Failed to send Telegram message:', error);
                return err(
                    error instanceof Error
                        ? error
                        : new TelegramApiError(String(error))
                );
            }
        });
    }

    async sendWhaleAlert(transaction: ParsedTransactionDTO): Promise<Result<void>> {
        try {
            // Generate content using tweet generator
            const content = this.tweetGenerator.generateTweet(transaction);

            // Create inline keyboard
            const keyboard = {
                inline_keyboard: [
                    [
                        { text: '🔗 View on Solscan', url: getSolscanTxUrl(transaction.signature) }
                    ]
                ]
            };

            // Broadcast to all active subscribers (DMs and group chats)
            const subscribers = await this.subscriptionRepository.findAllActive();

            if (subscribers.length === 0) {
                logger.debug('No active subscribers, skipping whale alert');
                return ok(undefined);
            }

            let sent = 0;
            for (const sub of subscribers) {
                const result = await this.sendMessage(sub.chatId, content.text, {
                    parseMode: 'Markdown',
                    replyMarkup: keyboard,
                });
                if (result.success) {
                    sent++;
                }
            }

            logger.info(`📣 Whale alert sent to ${sent}/${subscribers.length} subscriber(s)`);

            return ok(undefined);
        } catch (error) {
            logger.error('Failed to send whale alert:', error);
            return err(
                error instanceof Error
                    ? error
                    : new TelegramApiError(String(error))
            );
        }
    }

    async broadcastToSubscribers(text: string): Promise<Result<number>> {
        try {
            const subscribers = await this.subscriptionRepository.findAllActive();
            let sent = 0;

            for (const sub of subscribers) {
                // Skip default chat (already sent)
                if (sub.chatId === this.defaultChatId) continue;

                const result = await this.sendMessage(sub.chatId, text, {
                    parseMode: 'Markdown',
                });

                if (result.success) {
                    sent++;
                }
            }

            logger.info(`Broadcast sent to ${sent} subscribers`);
            return ok(sent);
        } catch (error) {
            logger.error('Failed to broadcast:', error);
            return err(
                error instanceof Error
                    ? error
                    : new TelegramApiError(String(error))
            );
        }
    }

    async verifyBot(): Promise<boolean> {
        if (!this.bot) {
            return false;
        }

        try {
            const me = await this.bot.getMe();
            logger.info(`Telegram bot verified: @${me.username}`);
            return true;
        } catch (error) {
            logger.error('Failed to verify Telegram bot:', error);
            return false;
        }
    }

    isReady(): boolean {
        return this.ready && this.enabled && !this.dryRun;
    }

    /**
     * Get the underlying bot instance for advanced usage
     */
    getBot(): TelegramBot | null {
        return this.bot;
    }
}
