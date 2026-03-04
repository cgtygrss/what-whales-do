/**
 * Shared TypeScript types for the whale tracker bot
 */

// ============================================
// Transaction Types
// ============================================

export type TransactionType = 'BUY' | 'SELL' | 'SWAP';
export type AlertType = 'WHALE' | 'HIGH_VALUE';
export type SignalDirection = 'BUY' | 'SELL';

export interface AlertQualityMetadata {
    confidenceScore: number;
    reasons: string[];
    wallet24hTxCount?: number;
    wallet24hVolumeUsd?: number;
    walletWhaleScore?: number;
}

export interface AlertPreferences {
    minAlertUsd: number;
    minConfidenceScore: number;
    allowedAlertTypes: AlertType[];
    allowedTransactionTypes: TransactionType[];
}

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
    /** Bot detection score (0-100). Lower = more human-like. */
    botScore?: number;
    /** Whether this wallet has been verified as a non-bot whale. */
    isVerifiedWhale?: boolean;
    /** Behavioral classification: accumulator, distributor, flipper, diamond-hands */
    behaviorTag?: 'accumulator' | 'distributor' | 'flipper' | 'diamond-hands' | 'mixed';
    /** Realized PnL tracked across observed transactions (USD). */
    realizedPnlUsd?: number;
    /** Win rate across closed trades. */
    winRate?: number;
    /** Count of confirmed non-bot appearances. */
    verifiedAppearances?: number;
    /** Last time bot-detection analysis was run. */
    lastAnalyzedAt?: Date;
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
    alertMetadata?: AlertQualityMetadata;
}

export interface SubscriptionEntity {
    id?: string;
    chatId: string;
    isActive: boolean;
    plan: 'STANDARD';
    isPaid: boolean;
    subscribedAt: Date;
    unsubscribedAt?: Date;
    trialEndsAt?: Date;
    paidUntil?: Date;
    lastPaymentAt?: Date;
    alertPreferences: AlertPreferences;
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
    alertMetadata?: AlertQualityMetadata;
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

export interface TradingSignalDTO {
    direction: SignalDirection;
    confidenceScore: number;
    buyFlowUsd: number;
    sellFlowUsd: number;
    netFlowUsd: number;
    sampleSize: number;
    windowMinutes: number;
    reasons: string[];
    generatedAt: Date;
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
    enabled: boolean;
}

export interface TelegramConfig {
    botToken: string;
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

export interface WebhookConfig {
    port: number;
    path: string;
    publicUrl: string;
    secret?: string;
    minProcessSol: number;
    minProcessUsd?: number;
    transactionTypes: string[];
    accountAddresses: string[];
    /** Pre-seed Helius webhook ID to skip list+hydrate on startup */
    cachedWebhookId?: string;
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
    minAlertQualityScore: number;
    dbSaveThresholdUsd: number;
    logLevel: string;
    dryRun: boolean;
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
