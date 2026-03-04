/**
 * Helius Webhook Types
 * Types for handling incoming webhook payloads from Helius
 */

// Helius Enhanced Transaction Webhook Payload
export interface HeliusWebhookPayload {
    signature: string;
    type: string;
    source: string;
    timestamp: number;
    slot: number;
    fee: number;
    feePayer: string;
    description?: string;
    nativeTransfers: HeliusNativeTransfer[];
    tokenTransfers: HeliusTokenTransfer[];
    events?: {
        swap?: HeliusSwapEvent;
    };
    accountData?: HeliusAccountData[];
}

export interface HeliusNativeTransfer {
    fromUserAccount: string;
    toUserAccount: string;
    amount: number;
}

export interface HeliusTokenTransfer {
    fromUserAccount: string;
    toUserAccount: string;
    fromTokenAccount: string;
    toTokenAccount: string;
    tokenAmount: number;
    mint: string;
    tokenStandard: string;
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
    tokenInputs?: HeliusTokenInput[];
    tokenOutputs?: HeliusTokenOutput[];
    innerSwaps?: HeliusInnerSwap[];
}

export interface HeliusTokenInput {
    userAccount: string;
    tokenAccount: string;
    mint: string;
    rawTokenAmount: {
        tokenAmount: string;
        decimals: number;
    };
}

export interface HeliusTokenOutput {
    userAccount: string;
    tokenAccount: string;
    mint: string;
    rawTokenAmount: {
        tokenAmount: string;
        decimals: number;
    };
}

export interface HeliusInnerSwap {
    tokenInputs: HeliusTokenInput[];
    tokenOutputs: HeliusTokenOutput[];
    programInfo: {
        source: string;
        account: string;
        programName: string;
        instructionName: string;
    };
}

export interface HeliusAccountData {
    account: string;
    nativeBalanceChange: number;
    tokenBalanceChanges: TokenBalanceChange[];
}

export interface TokenBalanceChange {
    userAccount: string;
    tokenAccount: string;
    mint: string;
    rawTokenAmount: {
        tokenAmount: string;
        decimals: number;
    };
}

// Webhook Server Configuration
export interface WebhookServerConfig {
    port: number;
    path: string;
    secret?: string;
    host?: string;
}

// Webhook Registration Types
export interface WebhookRegistration {
    webhookId: string;
    webhookUrl: string;
    accountAddresses: string[];
    transactionTypes: string[];
    webhookType: 'enhanced' | 'raw' | 'discord';
    authHeader?: string;
}
