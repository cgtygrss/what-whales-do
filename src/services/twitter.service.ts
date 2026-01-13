import { TwitterApi, TweetV2PostTweetResult } from 'twitter-api-v2';
import Bottleneck from 'bottleneck';
import { getConfig } from '../config';
import logger from '../utils/logger';
import { TweetContent, ParsedTransaction } from '../types';
import { tweetGeneratorService } from './tweet-generator.service';
import { transactionRepository } from '../repositories/transaction.repository';

/**
 * Service for posting to Twitter
 */
export class TwitterService {
    private client: TwitterApi | null = null;
    private limiter: Bottleneck;
    private enabled: boolean;
    private dryRun: boolean;

    constructor() {
        const config = getConfig();
        this.enabled = config.twitter.enabled;
        this.dryRun = config.dryRun;

        // Rate limiter: Twitter allows 200 tweets per 15 minutes (free tier: 1500/month)
        // We'll be conservative with 1 tweet per minute
        this.limiter = new Bottleneck({
            minTime: 60000, // 1 minute between tweets
            maxConcurrent: 1,
        });

        if (this.enabled && !this.dryRun) {
            this.initializeClient(config);
        } else {
            logger.info(`Twitter service initialized (enabled: ${this.enabled}, dryRun: ${this.dryRun})`);
        }
    }

    /**
     * Initialize Twitter API client
     */
    private initializeClient(config: ReturnType<typeof getConfig>): void {
        try {
            this.client = new TwitterApi({
                appKey: config.twitter.apiKey,
                appSecret: config.twitter.apiSecret,
                accessToken: config.twitter.accessToken,
                accessSecret: config.twitter.accessSecret,
            });

            logger.info('✅ Twitter client initialized successfully');
        } catch (error) {
            logger.error('Failed to initialize Twitter client:', error);
            this.enabled = false;
        }
    }

    /**
     * Post a whale alert tweet
     */
    async postWhaleAlert(transaction: ParsedTransaction): Promise<string | null> {
        const tweetContent = tweetGeneratorService.generateTweet(transaction);
        return this.postTweet(tweetContent);
    }

    /**
     * Post a tweet
     */
    async postTweet(content: TweetContent): Promise<string | null> {
        return this.limiter.schedule(async () => {
            try {
                if (this.dryRun) {
                    logger.info(`[DRY RUN] Would post tweet:\n${content.text}`);
                    return 'dry-run-tweet-id';
                }

                if (!this.enabled || !this.client) {
                    logger.warn('Twitter posting is disabled or client not initialized');
                    return null;
                }

                logger.debug('Posting tweet...');
                const result = await this.client.v2.tweet(content.text);

                const tweetId = result.data.id;
                logger.info(`✅ Tweet posted successfully! ID: ${tweetId}`);

                // Mark transaction as tweeted
                await transactionRepository.markAsTweeted(content.transaction.signature, tweetId);

                return tweetId;
            } catch (error) {
                logger.error('Failed to post tweet:', error);
                return null;
            }
        });
    }

    /**
     * Post a thread of tweets
     */
    async postThread(tweets: string[], transaction: ParsedTransaction): Promise<string[] | null> {
        if (this.dryRun) {
            logger.info(`[DRY RUN] Would post thread:\n${tweets.join('\n---\n')}`);
            return tweets.map((_, i) => `dry-run-tweet-${i}`);
        }

        if (!this.enabled || !this.client) {
            logger.warn('Twitter posting is disabled or client not initialized');
            return null;
        }

        const tweetIds: string[] = [];

        try {
            let previousTweetId: string | null = null;

            for (const tweetText of tweets) {
                await this.limiter.schedule(async () => {
                    try {
                        let result: TweetV2PostTweetResult;

                        if (previousTweetId) {
                            // Reply to previous tweet in thread
                            result = await this.client!.v2.tweet(tweetText, {
                                reply: { in_reply_to_tweet_id: previousTweetId },
                            });
                        } else {
                            // First tweet in thread
                            result = await this.client!.v2.tweet(tweetText);
                        }

                        previousTweetId = result.data.id;
                        tweetIds.push(result.data.id);
                        logger.debug(`Thread tweet posted: ${result.data.id}`);
                    } catch (error) {
                        logger.error('Failed to post thread tweet:', error);
                    }
                });
            }

            if (tweetIds.length > 0) {
                await transactionRepository.markAsTweeted(transaction.signature, tweetIds[0]);
                logger.info(`✅ Thread posted successfully! ${tweetIds.length} tweets`);
            }

            return tweetIds;
        } catch (error) {
            logger.error('Failed to post thread:', error);
            return null;
        }
    }

    /**
     * Post a whale alert thread
     */
    async postWhaleAlertThread(transaction: ParsedTransaction): Promise<string[] | null> {
        const tweets = tweetGeneratorService.generateThread(transaction);
        return this.postThread(tweets, transaction);
    }

    /**
     * Verify Twitter credentials
     */
    async verifyCredentials(): Promise<boolean> {
        if (!this.client) {
            return false;
        }

        try {
            const user = await this.client.v2.me();
            logger.info(`Twitter credentials verified. Logged in as: @${user.data.username}`);
            return true;
        } catch (error) {
            logger.error('Failed to verify Twitter credentials:', error);
            return false;
        }
    }

    /**
     * Get remaining tweet quota (estimated)
     */
    getRemainingQuota(): number {
        // This is an estimate - actual tracking would require API usage monitoring
        return this.limiter.counts().RECEIVED;
    }

    /**
     * Enable or disable Twitter posting
     */
    setEnabled(enabled: boolean): void {
        this.enabled = enabled;
        logger.info(`Twitter posting ${enabled ? 'enabled' : 'disabled'}`);
    }

    /**
     * Set dry run mode
     */
    setDryRun(dryRun: boolean): void {
        this.dryRun = dryRun;
        logger.info(`Dry run mode ${dryRun ? 'enabled' : 'disabled'}`);
    }

    /**
     * Check if service is ready
     */
    isReady(): boolean {
        return this.enabled && (this.dryRun || this.client !== null);
    }
}

export const twitterService = new TwitterService();
export default twitterService;
