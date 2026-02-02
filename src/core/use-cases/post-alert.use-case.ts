/**
 * Post Alert Use Case
 * Handles posting alerts to Twitter and Telegram
 */

import {
    ITwitterService,
    ITelegramService,
    ITransactionRepository,
    IEventBus,
    IUseCase,
    ITweetGenerator,
} from '../interfaces';
import { ParsedTransactionDTO } from '../../shared/types';
import { TweetPostedEvent } from '../events';
import logger from '../../shared/utils/logger';

interface PostAlertInput {
    transaction: ParsedTransactionDTO;
    channels: ('twitter' | 'telegram')[];
}

interface PostAlertOutput {
    twitter?: { success: boolean; tweetId?: string; error?: string };
    telegram?: { success: boolean; messagesSent?: number; error?: string };
}

export class PostAlertUseCase implements IUseCase<PostAlertInput, PostAlertOutput> {
    constructor(
        private readonly twitterService: ITwitterService,
        private readonly telegramService: ITelegramService,
        private readonly transactionRepository: ITransactionRepository,
        private readonly tweetGenerator: ITweetGenerator,
        private readonly eventBus: IEventBus
    ) {}

    async execute(input: PostAlertInput): Promise<PostAlertOutput> {
        const { transaction, channels } = input;
        const output: PostAlertOutput = {};

        // Process channels in parallel
        const promises: Promise<void>[] = [];

        if (channels.includes('twitter')) {
            promises.push(
                this.postToTwitter(transaction).then((result) => {
                    output.twitter = result;
                })
            );
        }

        if (channels.includes('telegram')) {
            promises.push(
                this.postToTelegram(transaction).then((result) => {
                    output.telegram = result;
                })
            );
        }

        await Promise.all(promises);

        return output;
    }

    private async postToTwitter(
        transaction: ParsedTransactionDTO
    ): Promise<{ success: boolean; tweetId?: string; error?: string }> {
        if (!this.twitterService.isEnabled()) {
            return { success: false, error: 'Twitter is disabled' };
        }

        try {
            const content = this.tweetGenerator.generateTweet(transaction);
            const result = await this.twitterService.postTweet(content);

            if (result.success) {
                // Update transaction record
                await this.transactionRepository.markAsTweeted(
                    transaction.signature,
                    result.data
                );

                // Publish event
                this.eventBus.publish(
                    new TweetPostedEvent({
                        tweetId: result.data,
                        transactionSignature: transaction.signature,
                    })
                );

                logger.info(`✅ Tweet posted: ${result.data}`);
                return { success: true, tweetId: result.data };
            }

            return { success: false, error: String(result.error) };
        } catch (error) {
            logger.error('Failed to post tweet:', error);
            return { success: false, error: String(error) };
        }
    }

    private async postToTelegram(
        transaction: ParsedTransactionDTO
    ): Promise<{ success: boolean; messagesSent?: number; error?: string }> {
        if (!this.telegramService.isReady()) {
            return { success: false, error: 'Telegram is not ready' };
        }

        try {
            const result = await this.telegramService.sendWhaleAlert(transaction);

            if (result.success) {
                logger.info(`✅ Telegram alert sent`);
                return { success: true, messagesSent: 1 };
            }

            return { success: false, error: String(result.error) };
        } catch (error) {
            logger.error('Failed to send Telegram alert:', error);
            return { success: false, error: String(error) };
        }
    }
}
