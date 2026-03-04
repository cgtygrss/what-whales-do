/**
 * Wallet Insight DTOs
 *
 * Report and result types for the wallet-insight use cases.
 * Extracted from the old WalletInsightsService.
 */

import { WalletInsightRow } from '../../domain/services/wallet-analyzer.service';

// ─── Generic Input ───────────────────────────────────────────────

export interface InsightsInput {
    days?: number;
    topN?: number;
    maxTransactions?: number;
}

// ─── Insights Report ─────────────────────────────────────────────

export interface TokenProfitInsight {
    mint: string;
    symbol?: string;
    realizedPnlUsd: number;
    walletCount: number;
}

export interface WalletInsightsReport {
    generatedAt: Date;
    periodDays: number;
    scannedTransactions: number;
    scannedWallets: number;
    sampledAtLimit: boolean;
    oldestTransactionAt?: Date;
    newestTransactionAt?: Date;
    likelyBots: number;
    realWhaleCount: number;
    highProfitWalletCount: number;
    profitableTokenCount: number;
    buyFlowUsd: number;
    sellFlowUsd: number;
    netFlowUsd: number;
    topWhales: WalletInsightRow[];
    topProfitWallets: WalletInsightRow[];
    topProfitTokens: TokenProfitInsight[];
}

// ─── Smart Money Consensus ───────────────────────────────────────

export interface SmartMoneyTokenEntry {
    mint: string;
    symbol?: string;
    smartWalletCount: number;
    totalBuyVolumeUsd: number;
    totalSellVolumeUsd: number;
    netFlowUsd: number;
    avgSmartWalletPnl: number;
    conviction: 'STRONG_BUY' | 'BUY' | 'NEUTRAL' | 'SELL' | 'STRONG_SELL';
}

export interface SmartMoneyConsensusReport {
    generatedAt: Date;
    periodDays: number;
    smartWalletsUsed: number;
    tokensAnalyzed: number;
    tokens: SmartMoneyTokenEntry[];
}

// ─── Token Deep Dive ─────────────────────────────────────────────

export interface TokenTopWallet {
    walletAddress: string;
    buyVolumeUsd: number;
    sellVolumeUsd: number;
    netFlowUsd: number;
    txCount: number;
    isWhale: boolean;
    isProfitable: boolean;
}

export interface TokenReportInput {
    tokenQuery: string;
    days?: number;
    topN?: number;
    maxTransactions?: number;
}

export interface TokenReport {
    mint: string;
    symbol?: string;
    generatedAt: Date;
    periodDays: number;
    totalVolumeUsd: number;
    buyVolumeUsd: number;
    sellVolumeUsd: number;
    netFlowUsd: number;
    uniqueWallets: number;
    totalTransactions: number;
    whaleWalletCount: number;
    avgTxSizeUsd: number;
    largestTxUsd: number;
    buyToSellRatio: number;
    topWallets: TokenTopWallet[];
}

// ─── Whale Moves ─────────────────────────────────────────────────

export interface WhaleMove {
    walletAddress: string;
    type: 'BUY' | 'SELL' | 'SWAP';
    tokenSymbol?: string;
    tokenMint?: string;
    amountUsd: number;
    amountSol: number;
    timestamp: Date;
    signature: string;
}

export interface WhaleMovesInput {
    hours?: number;
    limit?: number;
    maxTransactions?: number;
}

export interface WhaleMovesReport {
    generatedAt: Date;
    periodHours: number;
    totalMoves: number;
    uniqueWhales: number;
    netFlowUsd: number;
    moves: WhaleMove[];
}

// ─── Dump Warnings ───────────────────────────────────────────────

export interface DumpWarningToken {
    mint: string;
    symbol?: string;
    buyVolumeUsd: number;
    sellVolumeUsd: number;
    netFlowUsd: number;
    whaleSellersCount: number;
}

export interface DumpWarningsInput {
    hours?: number;
    topN?: number;
    maxTransactions?: number;
}

export interface DumpWarningsReport {
    generatedAt: Date;
    periodHours: number;
    tokensScanned: number;
    dumpingTokens: DumpWarningToken[];
}

// ─── Alpha Scanner ───────────────────────────────────────────────

export interface AlphaToken {
    mint: string;
    symbol?: string;
    smartMoneyBuyVolume: number;
    smartMoneyWallets: number;
    totalWallets: number;
    walletConcentration: number;
    avgEntryUsd: number;
    firstSeenAt: Date;
    recentBuyMomentum: number;
    alphaScore: number;
}

export interface AlphaTokensInput {
    days?: number;
    topN?: number;
    maxTransactions?: number;
}

export interface AlphaReport {
    generatedAt: Date;
    periodDays: number;
    tokensScanned: number;
    alphaTokens: AlphaToken[];
}
