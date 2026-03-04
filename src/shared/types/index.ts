/**
 * Shared TypeScript types for the whale tracker bot
 */

// ============================================
// Transaction Types
// ============================================

export type TransactionType = 'BUY' | 'SELL' | 'SWAP';
export type AlertType = 'WHALE' | 'HIGH_VALUE';

export interface TokenInfo {
    mint: string;
    symbol?: string;
    name?: string;
    amount: number;
    decimals: number;
}

// ============================================
// Domain Entity Types
// ============================================

export interface WhaleEntity {
    id?: string;
    address: string;
    firstSeen: Date;
    lastActivity: Date;
    totalVolumeSol: number;
    totalVolumeUsd: number;
    transactionCount: number;
    largestTransactionSol: number;
    balanceSol: number;
    balanceUsd: number;
    tags: string[];
    score: number;
    isTracked: boolean;
    notes?: string;
}

export interface TransactionEntity {
    id?: string;
    signature: string;
    type: TransactionType;
    walletAddress: string;
    tokenMint?: string;
    tokenSymbol?: string;
    tokenName?: string;
    amountToken?: number;
    amountSol: number;
    amountUsd: number;
    timestamp: Date;
    slot: number;
    fromToken?: TokenInfo;
    toToken?: TokenInfo;
    alertType?: AlertType;
    tweeted: boolean;
    tweetId?: string;
    telegramSent: boolean;
    telegramMessageId?: string;
    isWhaleTransaction: boolean;
}

export interface SubscriptionEntity {
    id?: string;
    chatId: string;
    isActive: boolean;
    subscribedAt: Date;
    unsubscribedAt?: Date;
}

// ============================================
// DTO Types (Data Transfer Objects)
// ============================================

export interface ParsedTransactionDTO {
    signature: string;
    type: TransactionType;
    timestamp: Date;
    slot: number;
    walletAddress: string;
    tokenMint?: string;
    tokenSymbol?: string;
    tokenName?: string;
    amountToken?: number;
    amountSol: number;
    amountUsd: number;
    fromToken?: TokenInfo;
    toToken?: TokenInfo;
    alertType?: AlertType;
    raw?: unknown;
}

export interface WalletPortfolioDTO {
    address: string;
    solBalance: number;
    totalUsdValue: number;
}

export interface TweetContentDTO {
    text: string;
    transaction: ParsedTransactionDTO;
}

export interface BotStatsDTO {
    startedAt: Date;
    transactionsProcessed: number;
    whalesDetected: number;
    tweetsPosted: number;
    telegramMessagesSent: number;
    errors: number;
    lastPolledAt?: Date;
}

// ============================================
// Configuration Types
// ============================================

export interface TwitterConfig {
    apiKey: string;
    apiSecret: string;
    accessToken: string;
    accessSecret: string;
    clientId?: string;
    clientSecret?: string;
    enabled: boolean;
}

export interface TelegramConfig {
    botToken: string;
    chatId: string;
    enabled: boolean;
    adminChatIds?: string[];
}

export interface PremiumConfig {
    priceCents: number;
    currency: string;
    periodDays: number;
    walletAddress?: string;
    trialDays: number;
}

export interface AntiBotConfig {
    enabled: boolean;
    scoreThreshold: number;
    minSamples: number;
    windowMinutes: number;
    maxSamples: number;
    smallTradeUsd: number;
}

export interface RedisConfig {
    enabled: boolean;
    url?: string;
    keyPrefix: string;
    connectTimeoutMs: number;
    antiBotStateTtlSeconds: number;
}

export interface WebhookConfig {
    enabled: boolean;
    port: number;
    path: string;
    publicUrl: string;
    secret?: string;
    minProcessSol: number;
    minProcessUsd?: number;
    transactionTypes: string[];
    accountAddresses: string[];
}

export interface AppConfig {
    heliusApiKey: string;
    heliusRpcUrl: string;
    mongoUri: string;
    twitter: TwitterConfig;
    telegram: TelegramConfig;
    webhook: WebhookConfig;
    whaleThresholdSol: number;
    whaleThresholdUsd: number;
    alertThresholdUsd: number;
    dbSaveThresholdUsd: number;
    pollingIntervalMs: number;
    logLevel: string;
    dryRun: boolean;
    antiBot: AntiBotConfig;
    redis: RedisConfig;
    premium: PremiumConfig;
}

// ============================================
// Result Types (for error handling)
// ============================================

export type Result<T, E = Error> =
    | { success: true; data: T }
    | { success: false; error: E };

export function ok<T>(data: T): Result<T, never> {
    return { success: true, data };
}

export function err<E>(error: E): Result<never, E> {
    return { success: false, error };
}
