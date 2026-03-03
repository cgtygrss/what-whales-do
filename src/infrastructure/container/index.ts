/**
 * Dependency Injection Container
 * Manages all application dependencies and their lifecycle
 */

import {
    IWhaleRepository,
    ITransactionRepository,
    ISubscriptionRepository,
    IBlockchainService,
    ITwitterService,
    ITelegramService,
    ITweetGenerator,
} from '../../core/interfaces';
import { EventBus } from '../../core/events';
import { ProcessTransactionsUseCase } from '../../core/use-cases';
import { PostAlertUseCase } from '../../core/use-cases';
import { AppConfig } from '../../shared/types';

// Infrastructure imports
import { MongoWhaleRepository } from '../database/repositories/whale.repository';
import { MongoTransactionRepository } from '../database/repositories/transaction.repository';
import { MongoSubscriptionRepository } from '../database/repositories/subscription.repository';
import { HeliusService } from '../blockchain/helius.service';
import { TwitterService } from '../notifications/twitter.service';
import { TelegramService } from '../notifications/telegram.service';
import { TweetGeneratorService } from '../notifications/tweet-generator.service';

import logger from '../../shared/utils/logger';

/**
 * Container holds all application dependencies
 */
export class Container {
    private static instance: Container | null = null;
    private services: Map<string, unknown> = new Map();
    private initialized: boolean = false;

    private constructor() { }

    static getInstance(): Container {
        if (!Container.instance) {
            Container.instance = new Container();
        }
        return Container.instance;
    }

    static resetInstance(): void {
        Container.instance = null;
    }

    /**
     * Initialize all dependencies
     */
    initialize(config: AppConfig): void {
        if (this.initialized) {
            logger.warn('Container already initialized');
            return;
        }

        logger.info('Initializing dependency container...');

        // Register event bus (singleton)
        const eventBus = EventBus.getInstance();
        this.register('eventBus', eventBus);

        // Register repositories
        this.register('whaleRepository', new MongoWhaleRepository());
        this.register('transactionRepository', new MongoTransactionRepository());
        this.register('subscriptionRepository', new MongoSubscriptionRepository());

        // Register blockchain service
        this.register(
            'blockchainService',
            new HeliusService({
                apiKey: config.heliusApiKey,
                rpcUrl: config.heliusRpcUrl,
            })
        );

        // Register tweet generator
        this.register('tweetGenerator', new TweetGeneratorService());

        // Register Twitter service
        this.register(
            'twitterService',
            new TwitterService({
                ...config.twitter,
                dryRun: config.dryRun,
            })
        );

        // Register Telegram service
        this.register(
            'telegramService',
            new TelegramService(
                {
                    ...config.telegram,
                    dryRun: config.dryRun,
                },
                this.resolve<ISubscriptionRepository>('subscriptionRepository'),
                this.resolve<ITweetGenerator>('tweetGenerator')
            )
        );

        // Register use cases
        this.register(
            'processTransactionsUseCase',
            new ProcessTransactionsUseCase(
                this.resolve<IWhaleRepository>('whaleRepository'),
                this.resolve<ITransactionRepository>('transactionRepository'),
                this.resolve<IBlockchainService>('blockchainService'),
                eventBus,
                config
            )
        );

        this.register(
            'postAlertUseCase',
            new PostAlertUseCase(
                this.resolve<ITwitterService>('twitterService'),
                this.resolve<ITelegramService>('telegramService'),
                this.resolve<ITransactionRepository>('transactionRepository'),
                this.resolve<ITweetGenerator>('tweetGenerator'),
                eventBus
            )
        );

        this.initialized = true;
        logger.info('✅ Dependency container initialized');
    }

    /**
     * Register a service
     */
    register<T>(name: string, service: T): void {
        this.services.set(name, service);
    }

    /**
     * Resolve a service
     */
    resolve<T>(name: string): T {
        const service = this.services.get(name);
        if (!service) {
            throw new Error(`Service "${name}" not found in container`);
        }
        return service as T;
    }

    /**
     * Check if a service is registered
     */
    has(name: string): boolean {
        return this.services.has(name);
    }

    /**
     * Get all registered service names
     */
    getRegisteredServices(): string[] {
        return Array.from(this.services.keys());
    }

    /**
     * Check if container is initialized
     */
    isInitialized(): boolean {
        return this.initialized;
    }
}

// Export singleton getter
export const container = Container.getInstance();
