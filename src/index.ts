/**
 * 🐋 What Whales Do - Solana Whale Tracker Bot
 * 
 * A production-ready bot that monitors Solana blockchain for whale activity,
 * saves identified whales to MongoDB, and posts alerts to Twitter.
 */

import { getConfig } from './config';
import logger from './utils/logger';
import { connectDatabase, disconnectDatabase } from './database/connection';
import { heliusService } from './services/helius.service';
import { whaleDetectorService } from './services/whale-detector.service';
import { twitterService } from './services/twitter.service';
import { telegramService } from './services/telegram.service';
import { BotStats, ParsedTransaction } from './types';

// Bot state
let isRunning = false;

const stats: BotStats = {
    startedAt: new Date(),
    transactionsProcessed: 0,
    whalesDetected: 0,
    tweetsPosted: 0,
    errors: 0,
};

/**
 * Handle incoming transactions from the event listener
 */
async function handleTransactions(transactions: ParsedTransaction[]): Promise<void> {
    if (!isRunning) return;

    try {
        // Process transactions through whale detector
        const { whaleTransactions, newWhales, totalProcessed } =
            await whaleDetectorService.processTransactions(transactions);

        stats.transactionsProcessed += totalProcessed;
        stats.whalesDetected += newWhales.length;

        // Post alerts for whale transactions
        if (whaleTransactions.length > 0) {
            logger.info(`Found ${whaleTransactions.length} whale transactions to alert`);

            for (const tx of whaleTransactions) {
                // The twitterService.postWhaleAlert handles queuing and rate limiting internally (1 min delay)
                const tweetId = await twitterService.postWhaleAlert(tx);
                if (tweetId) {
                    stats.tweetsPosted++;
                }

                // Also send Telegram alerts (faster, separate rate limiting)
                if (telegramService.isReady()) {
                    await telegramService.postWhaleAlert(tx);
                }
            }
        }

        // Log new whales
        if (newWhales.length > 0) {
            logger.info(`🐋 ${newWhales.length} new whale(s) detected and saved!`);
            for (const address of newWhales) {
                logger.info(`  → ${address}`);
            }
        }

    } catch (error) {
        stats.errors++;
        logger.error('Error processing transactions:', error);
    }
}

/**
 * Start the bot
 */
async function start(): Promise<void> {
    const config = getConfig();

    logger.info('🐋 Starting Whale Tracker Bot...');
    logger.info(`Configuration:`);
    logger.info(`  - Whale threshold: ${config.whaleThresholdSol} SOL / $${config.whaleThresholdUsd} USD`);
    logger.info(`  - Event Listener: Enabled (Jupiter Aggregator)`);
    logger.info(`  - Twitter enabled: ${config.twitter.enabled}`);
    logger.info(`  - Telegram enabled: ${config.telegram.enabled}`);
    logger.info(`  - Dry run mode: ${config.dryRun}`);

    try {
        // Connect to MongoDB
        await connectDatabase();

        // Verify Twitter credentials (if enabled)
        if (config.twitter.enabled && !config.dryRun) {
            const verified = await twitterService.verifyCredentials();
            if (!verified) {
                logger.warn('Twitter credentials could not be verified. Tweets may fail.');
            }
        }

        // Verify Telegram bot (if enabled)
        if (config.telegram.enabled && !config.dryRun) {
            const verified = await telegramService.verifyBot();
            if (!verified) {
                logger.warn('Telegram bot could not be verified. Messages may fail.');
            }
        }

        // Start listening
        isRunning = true;
        stats.startedAt = new Date();

        logger.info('✅ Bot started successfully!');
        logger.info(`Listening for transactions...`);

        // Start monitoring transactions
        await heliusService.monitorTransactions(handleTransactions);

    } catch (error) {
        logger.error('Failed to start bot:', error);
        process.exit(1);
    }
}

/**
 * Stop the bot gracefully
 */
async function stop(): Promise<void> {
    logger.info('Stopping Whale Tracker Bot...');
    isRunning = false;

    // Stop monitoring
    await heliusService.stopMonitoring();

    // Print final stats
    const uptime = Date.now() - stats.startedAt.getTime();
    const uptimeMinutes = Math.floor(uptime / 60000);

    logger.info('📊 Final Statistics:');
    logger.info(`  - Uptime: ${uptimeMinutes} minutes`);
    logger.info(`  - Transactions processed: ${stats.transactionsProcessed}`);
    logger.info(`  - Whales detected: ${stats.whalesDetected}`);
    logger.info(`  - Tweets posted: ${stats.tweetsPosted}`);
    logger.info(`  - Errors: ${stats.errors}`);

    // Disconnect from database
    await disconnectDatabase();

    logger.info('✅ Bot stopped successfully');
}

/**
 * Handle graceful shutdown
 */
function setupGracefulShutdown(): void {
    const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGQUIT'];

    for (const signal of signals) {
        process.on(signal, async () => {
            logger.info(`Received ${signal}, initiating graceful shutdown...`);
            await stop();
            process.exit(0);
        });
    }

    // Handle uncaught exceptions
    process.on('uncaughtException', async (error) => {
        logger.error('Uncaught exception:', error);
        await stop();
        process.exit(1);
    });

    // Handle unhandled rejections
    process.on('unhandledRejection', async (reason) => {
        logger.error('Unhandled rejection:', reason);
        await stop();
        process.exit(1);
    });
}

/**
 * Get current bot statistics
 */
export function getStats(): BotStats {
    return { ...stats };
}

/**
 * Check if bot is running
 */
export function isBotRunning(): boolean {
    return isRunning;
}

// Main entry point
setupGracefulShutdown();
start().catch((error) => {
    logger.error('Fatal error:', error);
    process.exit(1);
});
