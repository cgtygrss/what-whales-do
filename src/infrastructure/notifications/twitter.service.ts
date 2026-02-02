/**
 * Twitter Service Implementation
 * Implements ITwitterService interface
 */

import { TwitterApi } from 'twitter-api-v2';
import Bottleneck from 'bottleneck';
import { ITwitterService } from '../../core/interfaces';
import {
    TweetContentDTO,
    Result,
    ok,
    err,
    TwitterConfig,
} from '../../shared/types';
import { TwitterApiError } from '../../shared/errors';
import logger from '../../shared/utils/logger';

export interface TwitterServiceConfig extends TwitterConfig {
    dryRun?: boolean;
    rateLimit?: {
        minTime: number;
        maxConcurrent: number;
    };
}

export class TwitterService implements ITwitterService {
    private client: TwitterApi | null = null;
    private limiter: Bottleneck;
    private enabled: boolean;
    private dryRun: boolean;

    constructor(config: TwitterServiceConfig) {
        this.enabled = config.enabled;
        this.dryRun = config.dryRun ?? false;

        // Rate limiter: 1 tweet per minute (conservative for free tier)
        this.limiter = new Bottleneck({
            minTime: config.rateLimit?.minTime ?? 60000,
            maxConcurrent: config.rateLimit?.maxConcurrent ?? 1,
        });

        if (this.enabled && !this.dryRun) {
            this.initializeClient(config);
        } else {
            logger.info(
                `Twitter service initialized (enabled: ${this.enabled}, dryRun: ${this.dryRun})`
            );
        }
    }

    private initializeClient(config: TwitterConfig): void {
        try {
            if (!config.apiKey || !config.apiSecret || !config.accessToken || !config.accessSecret) {
                logger.warn('Twitter credentials incomplete, disabling Twitter');
                this.enabled = false;
                return;
            }

            this.client = new TwitterApi({
                appKey: config.apiKey,
                appSecret: config.apiSecret,
                accessToken: config.accessToken,
                accessSecret: config.accessSecret,
            });

            logger.info('✅ Twitter client initialized successfully');
        } catch (error) {
            logger.error('Failed to initialize Twitter client:', error);
            this.enabled = false;
        }
    }

    async postTweet(content: TweetContentDTO): Promise<Result<string>> {
        return this.limiter.schedule(async () => {
            try {
                if (this.dryRun) {
                    logger.info(`[DRY RUN] Would post tweet:\n${content.text}`);
                    return ok('dry-run-tweet-id');
                }

                if (!this.enabled || !this.client) {
                    return err(new TwitterApiError('Twitter is disabled or not initialized'));
                }

                logger.debug('Posting tweet...');
                const result = await this.client.v2.tweet(content.text);

                const tweetId = result.data.id;
                logger.info(`✅ Tweet posted successfully! ID: ${tweetId}`);

                return ok(tweetId);
            } catch (error) {
                logger.error('Failed to post tweet:', error);
                return err(
                    error instanceof Error
                        ? error
                        : new TwitterApiError(String(error))
                );
            }
        });
    }

    async verifyCredentials(): Promise<boolean> {
        if (!this.client) {
            return false;
        }

        try {
            const user = await this.client.v2.me();
            logger.info(`Twitter verified. Logged in as: @${user.data.username}`);
            return true;
        } catch (error) {
            logger.error('Failed to verify Twitter credentials:', error);
            return false;
        }
    }

    isEnabled(): boolean {
        return this.enabled && !this.dryRun;
    }

    setEnabled(enabled: boolean): void {
        this.enabled = enabled;
        logger.info(`Twitter posting ${enabled ? 'enabled' : 'disabled'}`);
    }
}
