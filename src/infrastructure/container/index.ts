/**
 * Dependency Injection Container
 *
 * Wires up the entire application graph following clean architecture:
 *   domain services → application use cases → application services
 *   ← infrastructure adapters
 */

import {
    ITransactionRepository,
    IWhaleRepository,
    ISubscriptionRepository,
    ITwitterService,
    ITelegramService,
    ITweetGenerator,
    IBlockchainService,
    IEventBus,
} from '../../domain/ports';
import { WalletAnalyzer } from '../../domain/services';
import { EventBus } from '../events/event-bus.impl';
import { AppConfig } from '../../shared/types';

// Infrastructure
import { MongoTransactionRepository } from '../database/repositories/transaction.repository';
import { MongoWhaleRepository } from '../database/repositories/whale.repository';
import { MongoSubscriptionRepository } from '../database/repositories/subscription.repository';
import { HeliusService } from '../blockchain/helius.service';
import { TwitterService } from '../notifications/twitter.service';
import { TelegramService } from '../notifications/telegram.service';
import { TweetGeneratorService } from '../notifications/tweet-generator.service';
import { MemoryCache } from '../cache/memory-cache';

// Application use cases
import { ProcessTransactionsUseCase } from '../../application/use-cases/process-transactions.use-case';
import { PostAlertUseCase } from '../../application/use-cases/post-alert.use-case';
import { BuildInsightsReportUseCase } from '../../application/use-cases/build-insights-report.use-case';
import { BuildSmartMoneyUseCase } from '../../application/use-cases/build-smart-money.use-case';
import { BuildTokenReportUseCase } from '../../application/use-cases/build-token-report.use-case';
import { BuildWhaleMovesUseCase } from '../../application/use-cases/build-whale-moves.use-case';
import { BuildDumpWarningsUseCase } from '../../application/use-cases/build-dump-warnings.use-case';
import { BuildAlphaTokensUseCase } from '../../application/use-cases/build-alpha-tokens.use-case';

// Application services
import { AppLifecycleService } from '../../application/services/app-lifecycle.service';
import { WebhookOrchestratorService } from '../../application/services/webhook-orchestrator.service';
import { SignalEngineService } from '../../application/services/signal-engine.service';

import logger from '../../shared/utils/logger';

export class Container {
    private static instance: Container | null = null;
    private services = new Map<string, unknown>();
    private initialized = false;

    private constructor() {}

    static getInstance(): Container {
        if (!Container.instance) Container.instance = new Container();
        return Container.instance;
    }

    static resetInstance(): void {
        Container.instance = null;
    }

    initialize(config: AppConfig): void {
        if (this.initialized) { logger.warn('Container already initialized'); return; }
        logger.info('Initializing dependency container...');

        // ── Event Bus (singleton) ─────────────────────────────────
        const eventBus = EventBus.getInstance();
        this.register<IEventBus>('eventBus', eventBus);

        // ── Repositories ──────────────────────────────────────────
        this.register<ITransactionRepository>('transactionRepository', new MongoTransactionRepository());
        this.register<IWhaleRepository>('whaleRepository', new MongoWhaleRepository());
        this.register<ISubscriptionRepository>(
            'subscriptionRepository',
            new MongoSubscriptionRepository(config.premium.trialDays),
        );

        // ── External Service Adapters ─────────────────────────────
        this.register<IBlockchainService>(
            'blockchainService',
            new HeliusService({ apiKey: config.heliusApiKey, rpcUrl: config.heliusRpcUrl }),
        );
        this.register<ITweetGenerator>('tweetGenerator', new TweetGeneratorService());
        this.register<ITwitterService>(
            'twitterService',
            new TwitterService({ ...config.twitter, dryRun: config.dryRun }),
        );
        this.register<ITelegramService>(
            'telegramService',
            new TelegramService(
                { ...config.telegram, dryRun: config.dryRun },
                this.resolve<ISubscriptionRepository>('subscriptionRepository'),
            ),
        );

        // ── Domain Services ───────────────────────────────────────
        const walletAnalyzer = new WalletAnalyzer();
        this.register('walletAnalyzer', walletAnalyzer);

        // ── Shared Cache ──────────────────────────────────────────
        const insightCache = new MemoryCache();
        this.register('insightCache', insightCache);

        // ── Application Use Cases ─────────────────────────────────
        const txRepo = this.resolve<ITransactionRepository>('transactionRepository');
        const whaleRepo = this.resolve<IWhaleRepository>('whaleRepository');

        this.register(
            'processTransactionsUseCase',
            new ProcessTransactionsUseCase(txRepo, eventBus, config, walletAnalyzer, whaleRepo),
        );
        this.register(
            'postAlertUseCase',
            new PostAlertUseCase(
                this.resolve<ITwitterService>('twitterService'),
                this.resolve<ITelegramService>('telegramService'),
                txRepo,
                this.resolve<ITweetGenerator>('tweetGenerator'),
                eventBus,
            ),
        );
        this.register('buildInsightsReport', new BuildInsightsReportUseCase(txRepo, walletAnalyzer, insightCache));
        this.register('buildSmartMoney', new BuildSmartMoneyUseCase(txRepo, walletAnalyzer, insightCache));
        this.register('buildTokenReport', new BuildTokenReportUseCase(txRepo, walletAnalyzer, insightCache));
        this.register('buildWhaleMoves', new BuildWhaleMovesUseCase(txRepo, walletAnalyzer, insightCache));
        this.register('buildDumpWarnings', new BuildDumpWarningsUseCase(txRepo, walletAnalyzer, insightCache));
        this.register('buildAlphaTokens', new BuildAlphaTokensUseCase(txRepo, walletAnalyzer, insightCache));

        // ── Application Services ──────────────────────────────────
        const telegramService = this.resolve<ITelegramService>('telegramService');
        const twitterService = this.resolve<ITwitterService>('twitterService');
        const subRepo = this.resolve<ISubscriptionRepository>('subscriptionRepository');

        const signalEngine = new SignalEngineService(telegramService);
        this.register('signalEngine', signalEngine);

        const lifecycle = new AppLifecycleService(eventBus, config);
        lifecycle.setTelegramService(telegramService);
        this.register('appLifecycle', lifecycle);

        const orchestrator = new WebhookOrchestratorService(
            this.resolve<ProcessTransactionsUseCase>('processTransactionsUseCase'),
            this.resolve<PostAlertUseCase>('postAlertUseCase'),
            signalEngine,
            lifecycle,
            eventBus,
            twitterService,
            telegramService,
            subRepo,
            config,
        );
        this.register('webhookOrchestrator', orchestrator);

        // Wire the lifecycle to route webhooks through the orchestrator
        lifecycle.setWebhookHandler((payloads) => orchestrator.handleWebhookPayloads(payloads));

        this.initialized = true;
        logger.info('✅ Dependency container initialized');
    }

    register<T>(name: string, service: T): void {
        this.services.set(name, service);
    }

    resolve<T>(name: string): T {
        const s = this.services.get(name);
        if (!s) throw new Error(`Service "${name}" not found in container`);
        return s as T;
    }

    has(name: string): boolean { return this.services.has(name); }
    getRegisteredServices(): string[] { return Array.from(this.services.keys()); }
    isInitialized(): boolean { return this.initialized; }
}

export const container = Container.getInstance();
