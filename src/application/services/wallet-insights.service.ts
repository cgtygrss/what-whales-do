/**
 * Wallet Insights Service
 * Builds actionable wallet intelligence: real whales, likely bots, and high-profit wallets.
 */

import { ITransactionRepository } from '../../core/interfaces';
import { TokenInfo, TransactionEntity } from '../../shared/types';

const DAY_MS = 24 * 60 * 60 * 1000;
const SOL_MINT = 'So11111111111111111111111111111111111111112';

interface PositionState {
    quantity: number;
    costUsd: number;
}

interface TokenProfitAccumulator {
    symbol?: string;
    realizedPnlUsd: number;
    wallets: Set<string>;
}

interface TradeLeg {
    side: 'BUY' | 'SELL';
    tokenMint: string;
    tokenSymbol?: string;
    tokenAmount: number;
    usdValue: number;
}

export interface WalletInsightRow {
    walletAddress: string;
    txCount: number;
    totalVolumeUsd: number;
    avgTxUsd: number;
    largestTxUsd: number;
    uniqueTokenCount: number;
    activeDays: number;
    buyCount: number;
    sellCount: number;
    botScore: number;
    isLikelyBot: boolean;
    whaleScore: number;
    isRealWhale: boolean;
    realizedPnlUsd: number;
    realizedRoiPct: number;
    winRate: number;
    closedTrades: number;
    isHighProfitWallet: boolean;
}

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

export interface BuildWalletInsightsInput {
    days?: number;
    topN?: number;
    maxTransactions?: number;
}

// ─── Smart Money Consensus ──────────────────────────────────────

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

// ─── Token Deep Dive ────────────────────────────────────────────

export interface TokenTopWallet {
    walletAddress: string;
    buyVolumeUsd: number;
    sellVolumeUsd: number;
    netFlowUsd: number;
    txCount: number;
    isWhale: boolean;
    isProfitable: boolean;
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

// ─── Whale Moves ────────────────────────────────────────────────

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

export interface WhaleMovesReport {
    generatedAt: Date;
    periodHours: number;
    totalMoves: number;
    uniqueWhales: number;
    netFlowUsd: number;
    moves: WhaleMove[];
}

// ─── Alpha Scanner ──────────────────────────────────────────────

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

export interface AlphaReport {
    generatedAt: Date;
    periodDays: number;
    tokensScanned: number;
    alphaTokens: AlphaToken[];
}

export class WalletInsightsService {
    constructor(private readonly transactionRepository: ITransactionRepository) {}

    async buildReport(input: BuildWalletInsightsInput = {}): Promise<WalletInsightsReport> {
        const days = this.clamp(Math.floor(input.days ?? 7), 1, 30);
        const topN = this.clamp(Math.floor(input.topN ?? 5), 1, 10);
        const maxTransactions = this.clamp(Math.floor(input.maxTransactions ?? 5000), 200, 20000);

        const since = new Date(Date.now() - days * DAY_MS);
        const transactions = await this.transactionRepository.getByTimeRange(since, undefined, maxTransactions);

        if (transactions.length === 0) {
            return {
                generatedAt: new Date(),
                periodDays: days,
                scannedTransactions: 0,
                scannedWallets: 0,
                sampledAtLimit: false,
                oldestTransactionAt: undefined,
                newestTransactionAt: undefined,
                likelyBots: 0,
                realWhaleCount: 0,
                highProfitWalletCount: 0,
                profitableTokenCount: 0,
                buyFlowUsd: 0,
                sellFlowUsd: 0,
                netFlowUsd: 0,
                topWhales: [],
                topProfitWallets: [],
                topProfitTokens: [],
            };
        }

        const byWallet = new Map<string, TransactionEntity[]>();
        let buyFlowUsd = 0;
        let sellFlowUsd = 0;
        let oldestTransactionAt: Date | undefined;
        let newestTransactionAt: Date | undefined;

        for (const transaction of transactions) {
            const bucket = byWallet.get(transaction.walletAddress);
            if (bucket) {
                bucket.push(transaction);
            } else {
                byWallet.set(transaction.walletAddress, [transaction]);
            }

            if (!oldestTransactionAt || transaction.timestamp < oldestTransactionAt) {
                oldestTransactionAt = transaction.timestamp;
            }

            if (!newestTransactionAt || transaction.timestamp > newestTransactionAt) {
                newestTransactionAt = transaction.timestamp;
            }

            const leg = this.extractTradeLeg(transaction);
            if (!leg) {
                continue;
            }

            if (leg.side === 'BUY') {
                buyFlowUsd += leg.usdValue;
            } else {
                sellFlowUsd += leg.usdValue;
            }
        }

        const tokenPnlMap = new Map<string, TokenProfitAccumulator>();
        const walletRows: WalletInsightRow[] = [];
        let likelyBots = 0;

        for (const [walletAddress, walletTransactions] of byWallet.entries()) {
            const walletInsight = this.analyzeWallet(walletAddress, walletTransactions, tokenPnlMap);
            walletRows.push(walletInsight);
            if (walletInsight.isLikelyBot) {
                likelyBots += 1;
            }
        }

        const realWhales = walletRows
            .filter(row => row.isRealWhale)
            .sort((left, right) => {
                if (right.whaleScore !== left.whaleScore) {
                    return right.whaleScore - left.whaleScore;
                }
                return right.totalVolumeUsd - left.totalVolumeUsd;
            });
        const topWhales = realWhales.slice(0, topN);

        const highProfitWallets = walletRows
            .filter(row => row.isHighProfitWallet)
            .sort((left, right) => {
                if (right.realizedPnlUsd !== left.realizedPnlUsd) {
                    return right.realizedPnlUsd - left.realizedPnlUsd;
                }
                return right.realizedRoiPct - left.realizedRoiPct;
            });
        const topProfitWallets = highProfitWallets.slice(0, topN);

        const profitableTokens = Array.from(tokenPnlMap.entries())
            .map(([mint, stats]) => ({
                mint,
                symbol: stats.symbol,
                realizedPnlUsd: stats.realizedPnlUsd,
                walletCount: stats.wallets.size,
            }))
            .filter(token => token.realizedPnlUsd > 0)
            .sort((left, right) => right.realizedPnlUsd - left.realizedPnlUsd);
        const topProfitTokens = profitableTokens.slice(0, topN);

        return {
            generatedAt: new Date(),
            periodDays: days,
            scannedTransactions: transactions.length,
            scannedWallets: byWallet.size,
            sampledAtLimit: transactions.length >= maxTransactions,
            oldestTransactionAt,
            newestTransactionAt,
            likelyBots,
            realWhaleCount: realWhales.length,
            highProfitWalletCount: highProfitWallets.length,
            profitableTokenCount: profitableTokens.length,
            buyFlowUsd,
            sellFlowUsd,
            netFlowUsd: buyFlowUsd - sellFlowUsd,
            topWhales,
            topProfitWallets,
            topProfitTokens,
        };
    }

    // ─── Smart Money Consensus ──────────────────────────────────────

    async buildSmartMoneyConsensus(input: {
        days?: number;
        topN?: number;
        maxTransactions?: number;
    } = {}): Promise<SmartMoneyConsensusReport> {
        const days = this.clamp(Math.floor(input.days ?? 7), 1, 30);
        const topN = this.clamp(Math.floor(input.topN ?? 10), 1, 20);
        const maxTransactions = this.clamp(Math.floor(input.maxTransactions ?? 7000), 200, 20000);

        const since = new Date(Date.now() - days * DAY_MS);
        const transactions = await this.transactionRepository.getByTimeRange(since, undefined, maxTransactions);

        if (transactions.length === 0) {
            return {
                generatedAt: new Date(),
                periodDays: days,
                smartWalletsUsed: 0,
                tokensAnalyzed: 0,
                tokens: [],
            };
        }

        // Step 1: Identify smart wallets (profitable non-bot wallets)
        const byWallet = new Map<string, TransactionEntity[]>();
        for (const tx of transactions) {
            const bucket = byWallet.get(tx.walletAddress);
            if (bucket) {
                bucket.push(tx);
            } else {
                byWallet.set(tx.walletAddress, [tx]);
            }
        }

        const dummyPnlMap = new Map<string, TokenProfitAccumulator>();
        const smartWallets = new Set<string>();

        for (const [addr, txs] of byWallet.entries()) {
            const row = this.analyzeWallet(addr, txs, dummyPnlMap);
            if (!row.isLikelyBot && row.closedTrades >= 2 && row.winRate >= 0.45 && row.realizedPnlUsd > 0) {
                smartWallets.add(addr);
            }
        }

        if (smartWallets.size === 0) {
            return {
                generatedAt: new Date(),
                periodDays: days,
                smartWalletsUsed: 0,
                tokensAnalyzed: 0,
                tokens: [],
            };
        }

        // Step 2: Track what tokens smart wallets are buying/selling
        const tokenMap = new Map<string, {
            symbol?: string;
            smartWallets: Set<string>;
            buyVolumeUsd: number;
            sellVolumeUsd: number;
            pnlSum: number;
            pnlCount: number;
        }>();

        for (const tx of transactions) {
            if (!smartWallets.has(tx.walletAddress)) {
                continue;
            }

            const leg = this.extractTradeLeg(tx);
            if (!leg) {
                continue;
            }

            const entry = tokenMap.get(leg.tokenMint) || {
                symbol: leg.tokenSymbol,
                smartWallets: new Set<string>(),
                buyVolumeUsd: 0,
                sellVolumeUsd: 0,
                pnlSum: 0,
                pnlCount: 0,
            };

            if (!entry.symbol && leg.tokenSymbol) {
                entry.symbol = leg.tokenSymbol;
            }

            entry.smartWallets.add(tx.walletAddress);
            if (leg.side === 'BUY') {
                entry.buyVolumeUsd += leg.usdValue;
            } else {
                entry.sellVolumeUsd += leg.usdValue;
            }

            tokenMap.set(leg.tokenMint, entry);
        }

        // Step 3: Compute PnL per smart wallet for each token
        for (const [addr, txs] of byWallet.entries()) {
            if (!smartWallets.has(addr)) {
                continue;
            }
            const walletRow = this.analyzeWallet(addr, txs, new Map());
            // Distribute wallet PnL proportionally across tokens traded
            const tokenLegs = new Map<string, number>();
            let totalLegVolume = 0;
            for (const tx of txs) {
                const leg = this.extractTradeLeg(tx);
                if (leg) {
                    tokenLegs.set(leg.tokenMint, (tokenLegs.get(leg.tokenMint) || 0) + leg.usdValue);
                    totalLegVolume += leg.usdValue;
                }
            }
            if (totalLegVolume > 0) {
                for (const [mint, vol] of tokenLegs.entries()) {
                    const entry = tokenMap.get(mint);
                    if (entry) {
                        const proportionalPnl = walletRow.realizedPnlUsd * (vol / totalLegVolume);
                        entry.pnlSum += proportionalPnl;
                        entry.pnlCount += 1;
                    }
                }
            }
        }

        // Step 4: Build result sorted by smart wallet count and net flow
        const tokens: SmartMoneyTokenEntry[] = Array.from(tokenMap.entries())
            .filter(([, stats]) => stats.smartWallets.size >= 2)
            .map(([mint, stats]) => {
                const netFlow = stats.buyVolumeUsd - stats.sellVolumeUsd;
                const totalFlow = stats.buyVolumeUsd + stats.sellVolumeUsd;
                const buySellRatio = totalFlow > 0 ? netFlow / totalFlow : 0;

                let conviction: SmartMoneyTokenEntry['conviction'] = 'NEUTRAL';
                if (buySellRatio >= 0.4) {
                    conviction = 'STRONG_BUY';
                } else if (buySellRatio >= 0.15) {
                    conviction = 'BUY';
                } else if (buySellRatio <= -0.4) {
                    conviction = 'STRONG_SELL';
                } else if (buySellRatio <= -0.15) {
                    conviction = 'SELL';
                }

                return {
                    mint,
                    symbol: stats.symbol,
                    smartWalletCount: stats.smartWallets.size,
                    totalBuyVolumeUsd: stats.buyVolumeUsd,
                    totalSellVolumeUsd: stats.sellVolumeUsd,
                    netFlowUsd: netFlow,
                    avgSmartWalletPnl: stats.pnlCount > 0 ? stats.pnlSum / stats.pnlCount : 0,
                    conviction,
                };
            })
            .sort((a, b) => {
                if (b.smartWalletCount !== a.smartWalletCount) {
                    return b.smartWalletCount - a.smartWalletCount;
                }
                return b.netFlowUsd - a.netFlowUsd;
            })
            .slice(0, topN);

        return {
            generatedAt: new Date(),
            periodDays: days,
            smartWalletsUsed: smartWallets.size,
            tokensAnalyzed: tokenMap.size,
            tokens,
        };
    }

    // ─── Token Deep Dive ────────────────────────────────────────────

    async buildTokenReport(input: {
        tokenQuery: string;
        days?: number;
        topN?: number;
        maxTransactions?: number;
    }): Promise<TokenReport | null> {
        const days = this.clamp(Math.floor(input.days ?? 7), 1, 30);
        const topN = this.clamp(Math.floor(input.topN ?? 5), 1, 10);
        const maxTransactions = this.clamp(Math.floor(input.maxTransactions ?? 7000), 200, 20000);
        const query = input.tokenQuery.trim();

        const since = new Date(Date.now() - days * DAY_MS);
        const transactions = await this.transactionRepository.getByTimeRange(since, undefined, maxTransactions);

        // Find transactions matching the token by symbol or mint
        const isAddress = /^[A-Za-z0-9]{32,44}$/.test(query);
        const matchingTxs: TransactionEntity[] = [];
        let resolvedMint = '';
        let resolvedSymbol: string | undefined;

        for (const tx of transactions) {
            const leg = this.extractTradeLeg(tx);
            if (!leg) {
                continue;
            }

            const symbolMatch = !isAddress
                && leg.tokenSymbol
                && leg.tokenSymbol.toUpperCase() === query.toUpperCase();
            const mintMatch = isAddress && leg.tokenMint === query;

            if (symbolMatch || mintMatch) {
                matchingTxs.push(tx);
                if (!resolvedMint) {
                    resolvedMint = leg.tokenMint;
                }
                if (!resolvedSymbol && leg.tokenSymbol) {
                    resolvedSymbol = leg.tokenSymbol;
                }
            }
        }

        if (matchingTxs.length === 0 || !resolvedMint) {
            return null;
        }

        // Analyze wallet-level behavior for smart wallet identification
        const allByWallet = new Map<string, TransactionEntity[]>();
        for (const tx of transactions) {
            const bucket = allByWallet.get(tx.walletAddress);
            if (bucket) {
                bucket.push(tx);
            } else {
                allByWallet.set(tx.walletAddress, [tx]);
            }
        }

        const whaleWallets = new Set<string>();
        const profitableWallets = new Set<string>();
        for (const [addr, txs] of allByWallet.entries()) {
            const row = this.analyzeWallet(addr, txs, new Map());
            if (row.isRealWhale) {
                whaleWallets.add(addr);
            }
            if (row.isHighProfitWallet) {
                profitableWallets.add(addr);
            }
        }

        // Per-wallet stats for this token
        const walletStats = new Map<string, {
            buyVolumeUsd: number;
            sellVolumeUsd: number;
            txCount: number;
        }>();

        let totalVolumeUsd = 0;
        let buyVolumeUsd = 0;
        let sellVolumeUsd = 0;
        let largestTxUsd = 0;

        for (const tx of matchingTxs) {
            const leg = this.extractTradeLeg(tx);
            if (!leg) {
                continue;
            }

            totalVolumeUsd += leg.usdValue;
            largestTxUsd = Math.max(largestTxUsd, leg.usdValue);

            if (leg.side === 'BUY') {
                buyVolumeUsd += leg.usdValue;
            } else {
                sellVolumeUsd += leg.usdValue;
            }

            const ws = walletStats.get(tx.walletAddress) || {
                buyVolumeUsd: 0,
                sellVolumeUsd: 0,
                txCount: 0,
            };
            ws.txCount += 1;
            if (leg.side === 'BUY') {
                ws.buyVolumeUsd += leg.usdValue;
            } else {
                ws.sellVolumeUsd += leg.usdValue;
            }
            walletStats.set(tx.walletAddress, ws);
        }

        const topWallets: TokenTopWallet[] = Array.from(walletStats.entries())
            .map(([addr, stats]) => ({
                walletAddress: addr,
                buyVolumeUsd: stats.buyVolumeUsd,
                sellVolumeUsd: stats.sellVolumeUsd,
                netFlowUsd: stats.buyVolumeUsd - stats.sellVolumeUsd,
                txCount: stats.txCount,
                isWhale: whaleWallets.has(addr),
                isProfitable: profitableWallets.has(addr),
            }))
            .sort((a, b) => (b.buyVolumeUsd + b.sellVolumeUsd) - (a.buyVolumeUsd + a.sellVolumeUsd))
            .slice(0, topN);

        const totalTxCount = matchingTxs.length;
        let whaleWalletCount = 0;
        for (const addr of walletStats.keys()) {
            if (whaleWallets.has(addr)) {
                whaleWalletCount += 1;
            }
        }

        return {
            mint: resolvedMint,
            symbol: resolvedSymbol,
            generatedAt: new Date(),
            periodDays: days,
            totalVolumeUsd,
            buyVolumeUsd,
            sellVolumeUsd,
            netFlowUsd: buyVolumeUsd - sellVolumeUsd,
            uniqueWallets: walletStats.size,
            totalTransactions: totalTxCount,
            whaleWalletCount,
            avgTxSizeUsd: totalTxCount > 0 ? totalVolumeUsd / totalTxCount : 0,
            largestTxUsd,
            buyToSellRatio: sellVolumeUsd > 0 ? buyVolumeUsd / sellVolumeUsd : buyVolumeUsd > 0 ? Infinity : 0,
            topWallets,
        };
    }

    // ─── Whale Moves (Short Horizon) ────────────────────────────────

    async buildWhaleMoves(input: {
        hours?: number;
        limit?: number;
        maxTransactions?: number;
    } = {}): Promise<WhaleMovesReport> {
        const hours = this.clamp(Math.floor(input.hours ?? 6), 1, 48);
        const limit = this.clamp(Math.floor(input.limit ?? 15), 1, 30);
        const maxTransactions = this.clamp(Math.floor(input.maxTransactions ?? 5000), 200, 20000);

        const since = new Date(Date.now() - hours * 60 * 60 * 1000);
        const transactions = await this.transactionRepository.getByTimeRange(since, undefined, maxTransactions);

        if (transactions.length === 0) {
            return {
                generatedAt: new Date(),
                periodHours: hours,
                totalMoves: 0,
                uniqueWhales: 0,
                netFlowUsd: 0,
                moves: [],
            };
        }

        // Identify whale wallets from this window
        const byWallet = new Map<string, TransactionEntity[]>();
        for (const tx of transactions) {
            const bucket = byWallet.get(tx.walletAddress);
            if (bucket) {
                bucket.push(tx);
            } else {
                byWallet.set(tx.walletAddress, [tx]);
            }
        }

        const whaleAddresses = new Set<string>();
        for (const [addr, txs] of byWallet.entries()) {
            const row = this.analyzeWallet(addr, txs, new Map());
            // Use relaxed whale criteria for short-horizon moves:
            // high volume or known whale score, not a bot
            if (!row.isLikelyBot && (
                row.isRealWhale
                || (row.totalVolumeUsd >= 100_000 && row.avgTxUsd >= 10_000)
                || (row.largestTxUsd >= 50_000)
            )) {
                whaleAddresses.add(addr);
            }
        }

        // Collect whale moves sorted by recency
        const moves: WhaleMove[] = [];
        let buyFlowUsd = 0;
        let sellFlowUsd = 0;

        const sorted = [...transactions]
            .filter(tx => whaleAddresses.has(tx.walletAddress))
            .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

        for (const tx of sorted) {
            const leg = this.extractTradeLeg(tx);
            const tokenSymbol = leg?.tokenSymbol || tx.tokenSymbol;
            const tokenMint = leg?.tokenMint || tx.tokenMint;

            if (leg) {
                if (leg.side === 'BUY') {
                    buyFlowUsd += leg.usdValue;
                } else {
                    sellFlowUsd += leg.usdValue;
                }
            }

            moves.push({
                walletAddress: tx.walletAddress,
                type: tx.type as 'BUY' | 'SELL' | 'SWAP',
                tokenSymbol,
                tokenMint,
                amountUsd: tx.amountUsd,
                amountSol: tx.amountSol,
                timestamp: tx.timestamp,
                signature: tx.signature,
            });

            if (moves.length >= limit) {
                break;
            }
        }

        return {
            generatedAt: new Date(),
            periodHours: hours,
            totalMoves: sorted.length,
            uniqueWhales: whaleAddresses.size,
            netFlowUsd: buyFlowUsd - sellFlowUsd,
            moves,
        };
    }

    // ─── Alpha Scanner ──────────────────────────────────────────────

    async buildAlphaTokens(input: {
        days?: number;
        topN?: number;
        maxTransactions?: number;
    } = {}): Promise<AlphaReport> {
        const days = this.clamp(Math.floor(input.days ?? 3), 1, 14);
        const topN = this.clamp(Math.floor(input.topN ?? 8), 1, 15);
        const maxTransactions = this.clamp(Math.floor(input.maxTransactions ?? 7000), 200, 20000);

        const since = new Date(Date.now() - days * DAY_MS);
        const transactions = await this.transactionRepository.getByTimeRange(since, undefined, maxTransactions);

        if (transactions.length === 0) {
            return {
                generatedAt: new Date(),
                periodDays: days,
                tokensScanned: 0,
                alphaTokens: [],
            };
        }

        // Step 1: Identify smart wallets
        const byWallet = new Map<string, TransactionEntity[]>();
        for (const tx of transactions) {
            const bucket = byWallet.get(tx.walletAddress);
            if (bucket) {
                bucket.push(tx);
            } else {
                byWallet.set(tx.walletAddress, [tx]);
            }
        }

        const smartWallets = new Set<string>();
        for (const [addr, txs] of byWallet.entries()) {
            const row = this.analyzeWallet(addr, txs, new Map());
            if (!row.isLikelyBot && row.closedTrades >= 2 && row.winRate >= 0.4 && row.realizedPnlUsd > 0) {
                smartWallets.add(addr);
            }
        }

        // Step 2: Track token-level activity
        const tokenActivity = new Map<string, {
            symbol?: string;
            allWallets: Set<string>;
            smartWallets: Set<string>;
            smartBuyVolume: number;
            smartSellVolume: number;
            totalBuyVolume: number;
            firstSeenAt: Date;
            recentBuyVolume: number;
            olderBuyVolume: number;
        }>();

        const midpoint = new Date(Date.now() - (days * DAY_MS) / 2);

        for (const tx of transactions) {
            const leg = this.extractTradeLeg(tx);
            if (!leg) {
                continue;
            }

            const entry = tokenActivity.get(leg.tokenMint) || {
                symbol: leg.tokenSymbol,
                allWallets: new Set<string>(),
                smartWallets: new Set<string>(),
                smartBuyVolume: 0,
                smartSellVolume: 0,
                totalBuyVolume: 0,
                firstSeenAt: tx.timestamp,
                recentBuyVolume: 0,
                olderBuyVolume: 0,
            };

            if (!entry.symbol && leg.tokenSymbol) {
                entry.symbol = leg.tokenSymbol;
            }

            entry.allWallets.add(tx.walletAddress);
            if (tx.timestamp < entry.firstSeenAt) {
                entry.firstSeenAt = tx.timestamp;
            }

            if (smartWallets.has(tx.walletAddress)) {
                entry.smartWallets.add(tx.walletAddress);
                if (leg.side === 'BUY') {
                    entry.smartBuyVolume += leg.usdValue;
                } else {
                    entry.smartSellVolume += leg.usdValue;
                }
            }

            if (leg.side === 'BUY') {
                entry.totalBuyVolume += leg.usdValue;
                if (tx.timestamp >= midpoint) {
                    entry.recentBuyVolume += leg.usdValue;
                } else {
                    entry.olderBuyVolume += leg.usdValue;
                }
            }

            tokenActivity.set(leg.tokenMint, entry);
        }

        // Step 3: Score alpha tokens
        const alphaTokens: AlphaToken[] = [];
        for (const [mint, stats] of tokenActivity.entries()) {
            // Skip tokens with no smart money interest
            if (stats.smartWallets.size === 0 || stats.smartBuyVolume <= 0) {
                continue;
            }

            // Skip tokens where smart money is net selling
            if (stats.smartSellVolume > stats.smartBuyVolume) {
                continue;
            }

            const walletConcentration = stats.allWallets.size > 0
                ? stats.smartWallets.size / stats.allWallets.size
                : 0;

            // Momentum: ratio of recent vs older buy volume (>1 = accelerating)
            const recentBuyMomentum = stats.olderBuyVolume > 0
                ? stats.recentBuyVolume / stats.olderBuyVolume
                : stats.recentBuyVolume > 0 ? 3.0 : 0;

            // Alpha Score: smart money concentration + momentum + exclusivity
            const concentrationScore = Math.min(30, walletConcentration * 100);
            const momentumScore = Math.min(25, recentBuyMomentum * 8);
            const smartCountScore = Math.min(20, stats.smartWallets.size * 5);
            const exclusivityScore = stats.allWallets.size <= 5
                ? 25
                : stats.allWallets.size <= 10
                    ? 15
                    : stats.allWallets.size <= 20
                        ? 8
                        : 0;

            const alphaScore = this.clamp(
                Math.round(concentrationScore + momentumScore + smartCountScore + exclusivityScore),
                0,
                100
            );

            if (alphaScore < 20) {
                continue;
            }

            alphaTokens.push({
                mint,
                symbol: stats.symbol,
                smartMoneyBuyVolume: stats.smartBuyVolume,
                smartMoneyWallets: stats.smartWallets.size,
                totalWallets: stats.allWallets.size,
                walletConcentration,
                avgEntryUsd: stats.smartBuyVolume / stats.smartWallets.size,
                firstSeenAt: stats.firstSeenAt,
                recentBuyMomentum,
                alphaScore,
            });
        }

        alphaTokens.sort((a, b) => b.alphaScore - a.alphaScore);

        return {
            generatedAt: new Date(),
            periodDays: days,
            tokensScanned: tokenActivity.size,
            alphaTokens: alphaTokens.slice(0, topN),
        };
    }

    private analyzeWallet(
        walletAddress: string,
        transactions: TransactionEntity[],
        tokenPnlMap: Map<string, TokenProfitAccumulator>
    ): WalletInsightRow {
        const ordered = [...transactions].sort(
            (left, right) => left.timestamp.getTime() - right.timestamp.getTime()
        );

        const positions = new Map<string, PositionState>();
        const tokenSet = new Set<string>();
        const activeDays = new Set<string>();
        const intervalsMinutes: number[] = [];

        let previousTimestampMs: number | null = null;
        let txCount = 0;
        let totalVolumeUsd = 0;
        let largestTxUsd = 0;
        let smallTradeCount = 0;

        let buyCount = 0;
        let sellCount = 0;

        let closedTrades = 0;
        let winningTrades = 0;
        let realizedPnlUsd = 0;
        let matchedCostUsd = 0;

        for (const transaction of ordered) {
            txCount += 1;
            totalVolumeUsd += transaction.amountUsd;
            largestTxUsd = Math.max(largestTxUsd, transaction.amountUsd);
            if (transaction.amountUsd < 10_000) {
                smallTradeCount += 1;
            }

            const currentTimestampMs = transaction.timestamp.getTime();
            const activeDay = transaction.timestamp.toISOString().slice(0, 10);
            activeDays.add(activeDay);

            if (previousTimestampMs !== null) {
                const interval = (currentTimestampMs - previousTimestampMs) / (1000 * 60);
                if (interval > 0) {
                    intervalsMinutes.push(interval);
                }
            }
            previousTimestampMs = currentTimestampMs;

            const leg = this.extractTradeLeg(transaction);
            if (!leg) {
                continue;
            }

            tokenSet.add(leg.tokenMint);

            if (leg.side === 'BUY') {
                buyCount += 1;
                const currentPosition = positions.get(leg.tokenMint) || { quantity: 0, costUsd: 0 };
                currentPosition.quantity += leg.tokenAmount;
                currentPosition.costUsd += leg.usdValue;
                positions.set(leg.tokenMint, currentPosition);
                continue;
            }

            sellCount += 1;
            const currentPosition = positions.get(leg.tokenMint);
            if (!currentPosition || currentPosition.quantity <= 0 || currentPosition.costUsd <= 0) {
                continue;
            }

            const matchedQuantity = Math.min(leg.tokenAmount, currentPosition.quantity);
            if (matchedQuantity <= 0) {
                continue;
            }

            const averageCostPerToken = currentPosition.costUsd / currentPosition.quantity;
            const matchedCost = averageCostPerToken * matchedQuantity;
            const matchedProceeds = leg.usdValue * (matchedQuantity / leg.tokenAmount);
            const tradePnl = matchedProceeds - matchedCost;

            realizedPnlUsd += tradePnl;
            matchedCostUsd += matchedCost;
            closedTrades += 1;
            if (tradePnl > 0) {
                winningTrades += 1;
            }

            currentPosition.quantity -= matchedQuantity;
            currentPosition.costUsd -= matchedCost;

            if (currentPosition.quantity <= 0.0000001 || currentPosition.costUsd <= 0.01) {
                positions.delete(leg.tokenMint);
            } else {
                positions.set(leg.tokenMint, currentPosition);
            }

            const tokenAccumulator = tokenPnlMap.get(leg.tokenMint) || {
                symbol: leg.tokenSymbol,
                realizedPnlUsd: 0,
                wallets: new Set<string>(),
            };
            if (!tokenAccumulator.symbol && leg.tokenSymbol) {
                tokenAccumulator.symbol = leg.tokenSymbol;
            }
            tokenAccumulator.realizedPnlUsd += tradePnl;
            tokenAccumulator.wallets.add(walletAddress);
            tokenPnlMap.set(leg.tokenMint, tokenAccumulator);
        }

        const avgTxUsd = txCount > 0 ? totalVolumeUsd / txCount : 0;
        const uniqueTokenCount = tokenSet.size;
        const activeDayCount = activeDays.size;

        const botScore = this.calculateBotScore({
            txCount,
            avgTxUsd,
            smallTradeCount,
            uniqueTokenCount,
            buyCount,
            sellCount,
            intervalsMinutes,
        });
        const isLikelyBot = botScore >= 60;

        const winRate = closedTrades > 0 ? winningTrades / closedTrades : 0;
        const realizedRoiPct = matchedCostUsd > 0 ? (realizedPnlUsd / matchedCostUsd) * 100 : 0;

        const whaleScore = this.calculateWhaleScore({
            totalVolumeUsd,
            avgTxUsd,
            largestTxUsd,
            activeDayCount,
            realizedPnlUsd,
            botScore,
        });

        const isRealWhale = !isLikelyBot
            && whaleScore >= 55
            && totalVolumeUsd >= 250_000
            && avgTxUsd >= 15_000
            && txCount >= 5;

        const isHighProfitWallet = !isLikelyBot
            && closedTrades >= 3
            && realizedPnlUsd >= 10_000
            && winRate >= 0.5;

        return {
            walletAddress,
            txCount,
            totalVolumeUsd,
            avgTxUsd,
            largestTxUsd,
            uniqueTokenCount,
            activeDays: activeDayCount,
            buyCount,
            sellCount,
            botScore,
            isLikelyBot,
            whaleScore,
            isRealWhale,
            realizedPnlUsd,
            realizedRoiPct,
            winRate,
            closedTrades,
            isHighProfitWallet,
        };
    }

    private calculateBotScore(input: {
        txCount: number;
        avgTxUsd: number;
        smallTradeCount: number;
        uniqueTokenCount: number;
        buyCount: number;
        sellCount: number;
        intervalsMinutes: number[];
    }): number {
        const frequencyComponent = Math.min(35, (input.txCount / 30) * 35);

        const smallTradeRatio = input.txCount > 0
            ? input.smallTradeCount / input.txCount
            : 0;
        const smallTradeComponent = smallTradeRatio * 20;

        const concentrationComponent = (
            input.uniqueTokenCount <= 2 && input.txCount >= 12
                ? 15
                : input.uniqueTokenCount <= 3 && input.txCount >= 20
                    ? 10
                    : 0
        );

        let regularityComponent = 0;
        if (input.intervalsMinutes.length >= 4) {
            const cv = this.coefficientOfVariation(input.intervalsMinutes);
            if (cv < 0.35) {
                regularityComponent = 20;
            } else if (cv < 0.6) {
                regularityComponent = 10;
            }
        }

        const buySellBalance = input.buyCount > 0 && input.sellCount > 0
            ? Math.min(input.buyCount, input.sellCount) / Math.max(input.buyCount, input.sellCount)
            : 0;

        const churnComponent = buySellBalance >= 0.8 && input.txCount >= 20 ? 10 : 0;

        const averageSizePenalty = input.avgTxUsd >= 40_000 ? -15 : input.avgTxUsd >= 20_000 ? -7 : 0;

        return this.clamp(
            Math.round(
                frequencyComponent
                + smallTradeComponent
                + concentrationComponent
                + regularityComponent
                + churnComponent
                + averageSizePenalty
            ),
            0,
            100
        );
    }

    private calculateWhaleScore(input: {
        totalVolumeUsd: number;
        avgTxUsd: number;
        largestTxUsd: number;
        activeDayCount: number;
        realizedPnlUsd: number;
        botScore: number;
    }): number {
        const volumeScore = Math.min(35, Math.log10(input.totalVolumeUsd + 1) * 6);
        const avgScore = Math.min(20, (input.avgTxUsd / 25_000) * 20);
        const largestScore = Math.min(20, (input.largestTxUsd / 150_000) * 20);
        const activityScore = Math.min(10, input.activeDayCount * 2);
        const profitScore = Math.min(15, (Math.max(input.realizedPnlUsd, 0) / 50_000) * 15);
        const botPenalty = input.botScore * 0.35;

        return this.clamp(
            Math.round(volumeScore + avgScore + largestScore + activityScore + profitScore - botPenalty),
            0,
            100
        );
    }

    private extractTradeLeg(transaction: TransactionEntity): TradeLeg | null {
        const fromToken = transaction.fromToken;
        const toToken = transaction.toToken;

        if (fromToken && toToken && transaction.amountUsd > 0) {
            if (
                this.isSolToken(fromToken)
                && !this.isSolToken(toToken)
                && toToken.amount > 0
            ) {
                return {
                    side: 'BUY',
                    tokenMint: toToken.mint,
                    tokenSymbol: toToken.symbol,
                    tokenAmount: toToken.amount,
                    usdValue: transaction.amountUsd,
                };
            }

            if (
                this.isSolToken(toToken)
                && !this.isSolToken(fromToken)
                && fromToken.amount > 0
            ) {
                return {
                    side: 'SELL',
                    tokenMint: fromToken.mint,
                    tokenSymbol: fromToken.symbol,
                    tokenAmount: fromToken.amount,
                    usdValue: transaction.amountUsd,
                };
            }
        }

        return null;
    }

    private isSolToken(token?: TokenInfo): boolean {
        if (!token) {
            return false;
        }

        const symbol = token.symbol?.toUpperCase() || '';
        return token.mint === SOL_MINT || symbol === 'SOL';
    }

    private coefficientOfVariation(values: number[]): number {
        if (values.length === 0) {
            return 0;
        }

        const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
        if (mean <= 0) {
            return 0;
        }

        const variance = values.reduce((sum, value) => {
            const diff = value - mean;
            return sum + diff * diff;
        }, 0) / values.length;

        const standardDeviation = Math.sqrt(variance);
        return standardDeviation / mean;
    }

    private clamp(value: number, min: number, max: number): number {
        return Math.min(max, Math.max(min, value));
    }
}
