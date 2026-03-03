/**
 * 🐋 What Whales Do - Solana Whale Tracker Bot
 * 
 * A production-ready bot that monitors Solana blockchain for whale activity,
 * saves identified whales to MongoDB, and posts alerts to Twitter/Telegram.
 * 
 * Architecture: Clean Architecture with Dependency Injection
 */

import { loadConfig } from './infrastructure/config';
import { connectDatabase, disconnectDatabase } from './infrastructure/database/connection';
import { container } from './infrastructure/container';
import { ApplicationService } from './application/services/application.service';
import {
    ITwitterService,
    ITelegramService,
    ITransactionRepository,
    ISubscriptionRepository,
    IWhaleRepository,
    ITweetGenerator,
    IEventBus,
} from './core/interfaces';
import { ProcessTransactionsUseCase, PostAlertUseCase } from './core/use-cases';
import { TelegramService } from './infrastructure/notifications/telegram.service';
import { TelegramCommandHandler } from './presentation/bot/telegram-commands';
import logger from './shared/utils/logger';

let application: ApplicationService | null = null;
let isShuttingDown = false;

/**
 * Bootstrap the application
 */
async function bootstrap(): Promise<void> {
    logger.info('🐋 Bootstrapping What Whales Do...');

    try {
        // Load configuration
        const config = loadConfig();

        // Connect to database
        await connectDatabase({
            uri: config.mongoUri,
            dbName: 'what-whales-do',
        });

        // Initialize dependency container
        container.initialize(config);

        // Get services from container
        const twitterService = container.resolve<ITwitterService>('twitterService');
        const telegramService = container.resolve<ITelegramService>('telegramService');
        const eventBus = container.resolve<IEventBus>('eventBus');
        const processTransactionsUseCase = container.resolve<ProcessTransactionsUseCase>('processTransactionsUseCase');
        const postAlertUseCase = container.resolve<PostAlertUseCase>('postAlertUseCase');
        const subscriptionRepository = container.resolve<ISubscriptionRepository>('subscriptionRepository');
        const whaleRepository = container.resolve<IWhaleRepository>('whaleRepository');

        // Create application service (with subscriber & whale awareness)
        application = new ApplicationService(
            twitterService,
            telegramService,
            processTransactionsUseCase,
            postAlertUseCase,
            eventBus,
            config,
            subscriptionRepository,
            whaleRepository
        );

        // Set up Telegram command handlers if enabled
        if (config.telegram.enabled) {
            const telegram = telegramService as TelegramService;
            const bot = telegram.getBot();

            if (bot) {
                const commandHandler = new TelegramCommandHandler(
                    bot,
                    container.resolve<ITransactionRepository>('transactionRepository'),
                    subscriptionRepository,
                    container.resolve<ITweetGenerator>('tweetGenerator'),
                    twitterService,
                    config.telegram
                );

                // Wire up subscription change callback so ApplicationService
                // refreshes its subscriber cache immediately
                commandHandler.setOnSubscriptionChange(() => {
                    application?.invalidateSubscriberCache();
                });

                commandHandler.register();
            }
        }

        // Start the application
        await application.start();
    } catch (error) {
        logger.error('Failed to bootstrap application:', error);
        throw error;
    }
}

/**
 * Graceful shutdown
 */
async function shutdown(): Promise<void> {
    if (isShuttingDown) {
        logger.debug('Shutdown already in progress, skipping...');
        return;
    }
    isShuttingDown = true;
    logger.info('Shutting down...');

    try {
        if (application) {
            await application.stop();
        }

        await disconnectDatabase();

        logger.info('✅ Shutdown complete');
    } catch (error) {
        logger.error('Error during shutdown:', error);
    }
}

/**
 * Set up graceful shutdown handlers
 */
function setupShutdownHandlers(): void {
    const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGQUIT'];

    for (const signal of signals) {
        process.on(signal, async () => {
            logger.info(`Received ${signal}, initiating graceful shutdown...`);
            await shutdown();
            process.exit(0);
        });
    }

    process.on('uncaughtException', async (error) => {
        logger.error('Uncaught exception:', error);
        await shutdown();
        process.exit(1);
    });

    process.on('unhandledRejection', (reason) => {
        logger.error('Unhandled rejection:', reason);
        // Don't exit — unhandled rejections are often non-fatal.
        // The specific operation that failed will log its own error.
    });
}

/**
 * Get current application stats
 */
export function getStats() {
    return application?.getStats() ?? null;
}

/**
 * Check if application is running
 */
export function isRunning(): boolean {
    return application?.isActive() ?? false;
}

// Main entry point
setupShutdownHandlers();

bootstrap().catch((error) => {
    logger.error('Fatal error during bootstrap:', error);
    process.exit(1);
});
