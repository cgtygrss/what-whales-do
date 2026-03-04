/**
 * Domain Ports — Public API
 * Re-exports all port interfaces so consumers can import from a single path.
 */

export {
    ITransactionRepository,
    IWhaleRepository,
    ISubscriptionRepository,
} from './repositories';

export {
    IBlockchainService,
    ITwitterService,
    ITelegramService,
    TelegramMessageOptions,
    ITweetGenerator,
    ProcessedTransactionsResult,
} from './services';

export {
    IDomainEvent,
    EventHandler,
    IEventBus,
    IUseCase,
} from './event-bus';
