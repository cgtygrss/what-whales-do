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
import {
    ITransactionRepository,
    ISubscriptionRepository,
    IWhaleRepository,
    ITwitterService,
    ITelegramService,
    ITweetGenerator,
    IBlockchainService,
    IEventBus,
} from './domain/ports';
import { BuildInsightsReportUseCase } from './application/use-cases/build-insights-report.use-case';
import { BuildSmartMoneyUseCase } from './application/use-cases/build-smart-money.use-case';
import { BuildTokenReportUseCase } from './application/use-cases/build-token-report.use-case';
import { BuildWhaleMovesUseCase } from './application/use-cases/build-whale-moves.use-case';
import { BuildDumpWarningsUseCase } from './application/use-cases/build-dump-warnings.use-case';
import { BuildAlphaTokensUseCase } from './application/use-cases/build-alpha-tokens.use-case';
import { AppLifecycleService } from './application/services/app-lifecycle.service';
import { WebhookOrchestratorService } from './application/services/webhook-orchestrator.service';
import { TelegramService } from './infrastructure/notifications/telegram.service';
import { TelegramCommandHandler } from './presentation/bot/telegram-commands';
import logger from './shared/utils/logger';

let lifecycle: AppLifecycleService | null = null;
let isShuttingDown = false;

/**
 * Bootstrap the application
 */
async function bootstrap(): Promise<void> {
    logger.info('🐋 Bootstrapping What Whales Do...');

    try {
        // Load configuration
        const config = loadConfig();

        // ─── STEP 1: Start HTTP server IMMEDIATELY ───────────────────
        // This must happen first so Render binds the port and Helius
        // webhook requests get a fast 200 response even during cold-start.
        // Incoming webhooks are buffered until the app is fully ready.
        const earlyLifecycle = new AppLifecycleService(
            { publish: () => {}, subscribe: () => {}, unsubscribe: () => {} } as IEventBus,
            config,
        );
        await earlyLifecycle.startHttpServerEarly();

        // ─── STEP 2: Connect to database ─────────────────────────────
        await connectDatabase({
            uri: config.mongoUri,
            dbName: 'what-whales-do',
        });

        // ─── STEP 3: Initialize DI container and real services ───────
        container.initialize(config);

        // Resolve the real lifecycle & orchestrator created by the container
        lifecycle = container.resolve<AppLifecycleService>('appLifecycle');
        const orchestrator = container.resolve<WebhookOrchestratorService>('webhookOrchestrator');

        // Transfer the already-running HTTP server + buffered payloads
        lifecycle.adoptFrom(earlyLifecycle);

        // Feed SOL price from the WebhookProcessor poller to HeliusService
        const blockchainService = container.resolve<IBlockchainService>('blockchainService');
        lifecycle.onSolPriceUpdate((price) => blockchainService.updateSolPrice(price));

        // ─── STEP 4: Set up Telegram command handlers ────────────────
        if (config.telegram.enabled) {
            const telegramService = container.resolve<ITelegramService>('telegramService');
            const telegram = telegramService as TelegramService;
            const bot = telegram.getBot();

            if (bot) {
                const commandHandler = new TelegramCommandHandler(
                    bot,
                    container.resolve<ITransactionRepository>('transactionRepository'),
                    container.resolve<ISubscriptionRepository>('subscriptionRepository'),
                    container.resolve<ITweetGenerator>('tweetGenerator'),
                    container.resolve<ITwitterService>('twitterService'),
                    container.resolve<BuildInsightsReportUseCase>('buildInsightsReport'),
                    container.resolve<BuildSmartMoneyUseCase>('buildSmartMoney'),
                    container.resolve<BuildTokenReportUseCase>('buildTokenReport'),
                    container.resolve<BuildWhaleMovesUseCase>('buildWhaleMoves'),
                    container.resolve<BuildDumpWarningsUseCase>('buildDumpWarnings'),
                    container.resolve<BuildAlphaTokensUseCase>('buildAlphaTokens'),
                    config.telegram,
                    config.premium,
                    container.resolve<IWhaleRepository>('whaleRepository'),
                );

                // Wire up subscription change callback so the orchestrator
                // refreshes its subscriber cache immediately
                commandHandler.setOnSubscriptionChange(() => {
                    orchestrator.invalidateSubscriberCache();
                });

                commandHandler.register();
            }
        }

        // Start the application
        await lifecycle.start();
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
        if (lifecycle) {
            await lifecycle.stop();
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

// Main entry point
setupShutdownHandlers();

bootstrap().catch((error) => {
    logger.error('Fatal error during bootstrap:', error);
    process.exit(1);
});
