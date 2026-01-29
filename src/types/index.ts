/**
 * TypeScript interfaces for the whale tracker bot
 */

// Transaction types from Helius
export type TransactionType = 'BUY' | 'SELL' | 'SWAP';

/**
 * Parsed transaction from Helius API
 */
export interface ParsedTransaction {
    signature: string;
    type: TransactionType;
    timestamp: Date;
    slot: number;

    // Wallet info
    walletAddress: string;

    // Token info
    tokenMint?: string;
    tokenSymbol?: string;
    tokenName?: string;

    // Amounts
    amountToken?: number;
    amountSol: number;
    amountUsd: number;

    // For swaps
    fromToken?: TokenInfo;
    toToken?: TokenInfo;

    // Raw data reference
    raw?: unknown;

    // Alert flagging
    alertType?: 'WHALE' | 'HIGH_VALUE';
}

/**
 * Token information
 */
export interface TokenInfo {
    mint: string;
    symbol?: string;
    name?: string;
    amount: number;
    decimals: number;
}

/**
 * Whale wallet stored in database
 */
export interface WhaleData {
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

/**
 * Transaction stored in database
 */
export interface TransactionData {
    signature: string;
    type: TransactionType;
    walletAddress: string;
    tokenMint?: string;
    tokenSymbol?: string;
    amountSol: number;
    amountUsd: number;
    timestamp: Date;
    tweeted: boolean;
    tweetId?: string;
    telegramSent: boolean;
    telegramMessageId?: string;
    isWhaleTransaction: boolean;
    alertType?: 'WHALE' | 'HIGH_VALUE';
}

/**
 * Tweet content generated for posting
 */
export interface TweetContent {
    text: string;
    transaction: ParsedTransaction;
}

/**
 * Bot statistics
 */
export interface BotStats {
    startedAt: Date;
    transactionsProcessed: number;
    whalesDetected: number;
    tweetsPosted: number;
    lastPolledAt?: Date;
    errors: number;
}

/**
 * Helius enhanced transaction response types
 */
export interface HeliusTokenTransfer {
    fromUserAccount: string;
    toUserAccount: string;
    fromTokenAccount: string;
    toTokenAccount: string;
    tokenAmount: number;
    mint: string;
    tokenStandard: string;
}

export interface HeliusNativeTransfer {
    fromUserAccount: string;
    toUserAccount: string;
    amount: number;
}

export interface HeliusTransaction {
    signature: string;
    type: string;
    source: string;
    timestamp: number;
    slot: number;
    fee: number;
    feePayer: string;
    nativeTransfers: HeliusNativeTransfer[];
    tokenTransfers: HeliusTokenTransfer[];
    description?: string;
    events?: {
        swap?: HeliusSwapEvent;
    };
}

export interface HeliusSwapEvent {
    nativeInput?: {
        account: string;
        amount: string;
    };
    nativeOutput?: {
        account: string;
        amount: string;
    };
    tokenInputs?: Array<{
        userAccount: string;
        tokenAccount: string;
        mint: string;
        rawTokenAmount: {
            tokenAmount: string;
            decimals: number;
        };
    }>;
    tokenOutputs?: Array<{
        userAccount: string;
        tokenAccount: string;
        mint: string;
        rawTokenAmount: {
            tokenAmount: string;
            decimals: number;
        };
    }>;
    tokenFees?: Array<{
        userAccount: string;
        tokenAccount: string;
        mint: string;
        rawTokenAmount: {
            tokenAmount: string;
            decimals: number;
        };
    }>;
    innerSwaps?: HeliusSwapEvent[];
}
