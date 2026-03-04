/**
 * Core Domain Interfaces (Ports)
 * These define the contracts that infrastructure must implement
 */

import {
    WhaleEntity,
    TransactionEntity,
    SubscriptionEntity,
    AlertPreferences,
    ParsedTransactionDTO,
    TradingSignalDTO,
    WalletPortfolioDTO,
    TweetContentDTO,
    Result,
} from '../../shared/types';

// ============================================
// Repository Interfaces (Data Access Ports)
// ============================================

export interface IWhaleRepository {
    findByAddress(address: string): Promise<WhaleEntity | null>;
    findAll(tracked?: boolean): Promise<WhaleEntity[]>;
    getTopWhales(limit: number): Promise<WhaleEntity[]>;
    getRecentlyActive(since: Date): Promise<WhaleEntity[]>;
    save(whale: WhaleEntity): Promise<WhaleEntity>;
    update(address: string, data: Partial<WhaleEntity>): Promise<WhaleEntity | null>;
    delete(address: string): Promise<boolean>;
    /** Find verified (non-bot) whale wallets, sorted by score descending. */
    getVerifiedWhales(limit: number): Promise<WhaleEntity[]>;
    /** Find wallets with botScore below threshold (likely human). */
    getNonBotWhales(maxBotScore: number, limit: number): Promise<WhaleEntity[]>;
    /** Batch lookup by addresses — returns a Map for fast lookups. */
    findByAddresses(addresses: string[]): Promise<Map<string, WhaleEntity>>;
}

export interface ITransactionRepository {
    findBySignature(signature: string): Promise<TransactionEntity | null>;
    exists(signature: string): Promise<boolean>;
    save(transaction: TransactionEntity): Promise<TransactionEntity>;
    getByWallet(walletAddress: string, limit: number): Promise<TransactionEntity[]>;
    getByTimeRange(since: Date, until?: Date, limit?: number): Promise<TransactionEntity[]>;
    getWhaleTransactions(since: Date, until?: Date): Promise<TransactionEntity[]>;
    getRecent(limit: number): Promise<TransactionEntity[]>;
    markAsTweeted(signature: string, tweetId: string): Promise<TransactionEntity | null>;
    getStats(): Promise<{
        total: number;
        whaleTransactions: number;
        tweeted: number;
    }>;
}

export interface ISubscriptionRepository {
    findByChatId(chatId: string): Promise<SubscriptionEntity | null>;
    findAllActive(): Promise<SubscriptionEntity[]>;
    subscribe(chatId: string, options?: { trialDays?: number }): Promise<SubscriptionEntity>;
    unsubscribe(chatId: string): Promise<boolean>;
    isSubscribed(chatId: string): Promise<boolean>;
    activatePaidSubscription(chatId: string, periodDays: number): Promise<SubscriptionEntity | null>;
    updateAlertPreferences(
        chatId: string,
        preferences: Partial<AlertPreferences>
    ): Promise<SubscriptionEntity | null>;
}

// ============================================
// External Service Interfaces (Infrastructure Ports)
// ============================================

export interface IBlockchainService {
    getWalletBalance(address: string): Promise<number>;
    getWalletPortfolio(address: string): Promise<WalletPortfolioDTO>;
}

export interface ITwitterService {
    postTweet(content: TweetContentDTO): Promise<Result<string>>;
    verifyCredentials(): Promise<boolean>;
    isEnabled(): boolean;
    setEnabled(enabled: boolean): void;
}

export interface ITelegramService {
    sendMessage(chatId: string, text: string, options?: TelegramMessageOptions): Promise<Result<string>>;
    sendWhaleAlert(transaction: ParsedTransactionDTO): Promise<Result<void>>;
    sendTradingSignal(signal: TradingSignalDTO): Promise<Result<void>>;
    broadcastToSubscribers(text: string): Promise<Result<number>>;
    verifyBot(): Promise<boolean>;
    isReady(): boolean;
    start(): Promise<void>;
    stop(): Promise<void>;
}

export interface TelegramMessageOptions {
    parseMode?: 'Markdown' | 'HTML';
    replyMarkup?: unknown;
}

// ============================================
// Domain Service Interfaces
// ============================================

export interface ProcessedTransactionsResult {
    whaleTransactions: ParsedTransactionDTO[];
    newWhales: string[];
    totalProcessed: number;
}

export interface ITweetGenerator {
    generateTweet(transaction: ParsedTransactionDTO): TweetContentDTO;
    generateThread(transaction: ParsedTransactionDTO): string[];
}

// ============================================
// Event System Interfaces
// ============================================

export interface IDomainEvent {
    readonly eventType: string;
    readonly occurredAt: Date;
    readonly payload: unknown;
}

export interface IEventBus {
    publish<T extends IDomainEvent>(event: T): void | Promise<void>;
    subscribe<T extends IDomainEvent>(
        eventType: string,
        handler: EventHandler<T>
    ): void;
    unsubscribe(eventType: string, handler: EventHandler<IDomainEvent>): void;
}

export type EventHandler<T extends IDomainEvent> = (event: T) => Promise<void>;

// ============================================
// Use Case Interfaces
// ============================================

export interface IUseCase<TInput, TOutput> {
    execute(input: TInput): Promise<TOutput>;
}
