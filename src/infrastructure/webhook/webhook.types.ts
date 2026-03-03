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

export type HeliusTransactionType = 
    | 'UNKNOWN'
    | 'NFT_BID'
    | 'NFT_GLOBAL_BID'
    | 'NFT_GLOBAL_BID_CANCELLED'
    | 'NFT_BID_CANCELLED'
    | 'NFT_LISTING'
    | 'NFT_CANCEL_LISTING'
    | 'NFT_SALE'
    | 'NFT_MINT'
    | 'NFT_AUCTION_CREATED'
    | 'NFT_AUCTION_UPDATED'
    | 'NFT_AUCTION_CANCELLED'
    | 'NFT_PARTICIPATION_REWARD'
    | 'NFT_MINT_REJECTED'
    | 'CREATE_STORE'
    | 'WHITELIST_CREATOR'
    | 'ADD_TO_WHITELIST'
    | 'REMOVE_FROM_WHITELIST'
    | 'AUCTION_MANAGER_CLAIM_BID'
    | 'EMPTY_PAYMENT_ACCOUNT'
    | 'UPDATE_PRIMARY_SALE_METADATA'
    | 'ADD_TOKEN_TO_VAULT'
    | 'ACTIVATE_VAULT'
    | 'INIT_VAULT'
    | 'INIT_BANK'
    | 'INIT_STAKE'
    | 'MERGE_STAKE'
    | 'SPLIT_STAKE'
    | 'SET_BANK_FLAGS'
    | 'SET_VAULT_LOCK'
    | 'UPDATE_VAULT_OWNER'
    | 'UPDATE_BANK_MANAGER'
    | 'RECORD_RARITY_POINTS'
    | 'ADD_RARITIES_TO_BANK'
    | 'INIT_FARM'
    | 'INIT_FARMER'
    | 'REFRESH_FARMER'
    | 'UPDATE_FARM'
    | 'AUTHORIZE_FUNDER'
    | 'DEAUTHORIZE_FUNDER'
    | 'FUND_REWARD'
    | 'CANCEL_REWARD'
    | 'LOCK_REWARD'
    | 'PAYOUT'
    | 'VALIDATE_SAFETY_DEPOSIT_BOX_V2'
    | 'SET_AUTHORITY'
    | 'INIT_AUCTION_MANAGER_V2'
    | 'UPDATE_EXTERNAL_PRICE_ACCOUNT'
    | 'AUCTION_HOUSE_CREATE'
    | 'CLOSE_ESCROW_ACCOUNT'
    | 'WITHDRAW'
    | 'DEPOSIT'
    | 'TRANSFER'
    | 'BURN'
    | 'BURN_NFT'
    | 'PLATFORM_FEE'
    | 'LOAN'
    | 'RESCIND_LOAN'
    | 'OFFER_LOAN'
    | 'CANCEL_OFFER'
    | 'LEND_FOR_NFT'
    | 'REQUEST_LOAN'
    | 'CANCEL_LOAN_REQUEST'
    | 'BORROW_SOL_FOR_NFT'
    | 'REBORROW_SOL_FOR_NFT'
    | 'CLAIM_NFT'
    | 'UPDATE_OFFER'
    | 'FORECLOSE_LOAN'
    | 'REPAY_LOAN'
    | 'TAKE_LOAN'
    | 'REQUEST_PNFT_MIGRATION'
    | 'START_PNFT_MIGRATION'
    | 'MIGRATE_TO_PNFT'
    | 'STAKE_TOKEN'
    | 'UNSTAKE_TOKEN'
    | 'STAKE_SOL'
    | 'UNSTAKE_SOL'
    | 'CLAIM_REWARDS'
    | 'BUY_SUBSCRIPTION'
    | 'SWAP'
    | 'INIT_SWAP'
    | 'CANCEL_SWAP'
    | 'REJECT_SWAP'
    | 'INITIALIZE_ACCOUNT'
    | 'TOKEN_MINT'
    | 'CREATE_APPARAISAL'
    | 'FUSE'
    | 'DEPOSIT_FRACTIONAL_POOL'
    | 'FRACTIONALIZE'
    | 'CREATE_RAFFLE'
    | 'BUY_TICKETS'
    | 'UPDATE_ITEM'
    | 'LIST_ITEM'
    | 'DELIST_ITEM'
    | 'ADD_ITEM'
    | 'CLOSE_ITEM'
    | 'BUY_ITEM'
    | 'FILL_ORDER'
    | 'UPDATE_ORDER'
    | 'CREATE_ORDER'
    | 'CLOSE_ORDER'
    | 'CANCEL_ORDER'
    | 'KICK_ITEM'
    | 'UPGRADE_FOX'
    | 'UPGRADE_FOX_REQUEST'
    | 'LOAN_FOX'
    | 'BORROW_FOX'
    | 'SWITCH_FOX_REQUEST'
    | 'SWITCH_FOX'
    | 'CREATE_ESCROW'
    | 'ACCEPT_REQUEST_ARTIST'
    | 'CANCEL_ESCROW'
    | 'ACCEPT_ESCROW_ARTIST'
    | 'ACCEPT_ESCROW_USER'
    | 'PLACE_BET'
    | 'PLACE_SOL_BET'
    | 'CREATE_BET'
    | 'COMPRESSED_NFT_MINT'
    | 'COMPRESSED_NFT_TRANSFER'
    | 'COMPRESSED_NFT_BURN'
    | 'COMPRESSED_NFT_REDEEM'
    | 'COMPRESSED_NFT_CANCEL_REDEEM'
    | 'COMPRESSED_NFT_DELEGATE'
    | 'COMPRESSED_NFT_VERIFY_CREATOR'
    | 'COMPRESSED_NFT_UNVERIFY_CREATOR'
    | 'COMPRESSED_NFT_VERIFY_COLLECTION'
    | 'COMPRESSED_NFT_UNVERIFY_COLLECTION'
    | 'COMPRESSED_NFT_SET_AND_VERIFY_COLLECTION'
    | 'ATTACH_METADATA'
    | 'REQUEST_PNFT_MIGRATION'
    | 'START_PNFT_MIGRATION'
    | 'MIGRATE_TO_PNFT'
    | 'UPDATE_RAFFLE'
    | 'ANY';
