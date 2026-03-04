/**
 * Repository Port Interfaces
 * Define the contracts that data-access infrastructure must implement.
 * No implementation details — only domain-level expectations.
 */

import {
    WhaleEntity,
    TransactionEntity,
    SubscriptionEntity,
    AlertPreferences,
} from '../../shared/types';

// ============================================
// Transaction Repository
// ============================================

export interface ITransactionRepository {
    findBySignature(signature: string): Promise<TransactionEntity | null>;
    exists(signature: string): Promise<boolean>;
    save(transaction: TransactionEntity): Promise<TransactionEntity>;
    getByWallet(walletAddress: string, limit: number): Promise<TransactionEntity[]>;
    getByTimeRange(since: Date, until?: Date, limit?: number): Promise<TransactionEntity[]>;
    getWhaleTransactions(since: Date, until?: Date): Promise<TransactionEntity[]>;
    getRecent(limit: number): Promise<TransactionEntity[]>;
    getRecentByType(type: 'BUY' | 'SELL' | 'SWAP', limit: number): Promise<TransactionEntity[]>;
    markAsTweeted(signature: string, tweetId: string): Promise<TransactionEntity | null>;
    getStats(): Promise<{
        total: number;
        whaleTransactions: number;
        tweeted: number;
    }>;
}

// ============================================
// Whale Repository
// ============================================

export interface IWhaleRepository {
    findByAddress(address: string): Promise<WhaleEntity | null>;
    findAll(tracked?: boolean): Promise<WhaleEntity[]>;
    getTopWhales(limit: number): Promise<WhaleEntity[]>;
    getRecentlyActive(since: Date): Promise<WhaleEntity[]>;
    save(whale: WhaleEntity): Promise<WhaleEntity>;
    update(address: string, data: Partial<WhaleEntity>): Promise<WhaleEntity | null>;
    delete(address: string): Promise<boolean>;
    getVerifiedWhales(limit: number): Promise<WhaleEntity[]>;
    getNonBotWhales(maxBotScore: number, limit: number): Promise<WhaleEntity[]>;
    findByAddresses(addresses: string[]): Promise<Map<string, WhaleEntity>>;
}

// ============================================
// Subscription Repository
// ============================================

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
