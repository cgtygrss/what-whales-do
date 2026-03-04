/**
 * External Service Port Interfaces
 * Define the contracts that infrastructure adapters must implement.
 */

import {
    ParsedTransactionDTO,
    TradingSignalDTO,
    WalletPortfolioDTO,
    TweetContentDTO,
    Result,
} from '../../shared/types';

// ============================================
// Blockchain Service
// ============================================

export interface IBlockchainService {
    getWalletBalance(address: string): Promise<number>;
    getWalletPortfolio(address: string): Promise<WalletPortfolioDTO>;
    updateSolPrice(price: number): void;
}

// ============================================
// Twitter Service
// ============================================

export interface ITwitterService {
    postTweet(content: TweetContentDTO): Promise<Result<string>>;
    verifyCredentials(): Promise<boolean>;
    isEnabled(): boolean;
    setEnabled(enabled: boolean): void;
}

// ============================================
// Telegram Service
// ============================================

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
// Tweet Generator
// ============================================

export interface ITweetGenerator {
    generateTweet(transaction: ParsedTransactionDTO): TweetContentDTO;
    generateThread(transaction: ParsedTransactionDTO): string[];
}

// ============================================
// Processed Transactions Result
// ============================================

export interface ProcessedTransactionsResult {
    whaleTransactions: ParsedTransactionDTO[];
    newWhales: string[];
    totalProcessed: number;
}
