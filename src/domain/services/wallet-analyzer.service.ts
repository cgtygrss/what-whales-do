/**
 * Wallet Analyzer Domain Service
 *
 * Pure business logic for analyzing wallets: bot detection, whale scoring,
 * PnL estimation, behavior classification, and trade-leg extraction.
 *
 * Previously duplicated between ProcessTransactionsUseCase and
 * WalletInsightsService — now a single source of truth.
 *
 * NO I/O, NO external dependencies — only operates on data passed in.
 */

import { TokenInfo, TransactionEntity, WhaleEntity } from '../../shared/types';

const SOL_MINT = 'So11111111111111111111111111111111111111112';

// ─── Output Types ────────────────────────────────────────────────

export interface TradeLeg {
    side: 'BUY' | 'SELL';
    tokenMint: string;
    tokenSymbol?: string;
    tokenAmount: number;
    usdValue: number;
}

export interface BotAnalysis {
    botScore: number;
    isLikelyBot: boolean;
}

export interface PnlAnalysis {
    realizedPnlUsd: number;
    winRate: number;
    closedTrades: number;
    winningTrades: number;
    matchedCostUsd: number;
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

export interface TokenProfitAccumulator {
    symbol?: string;
    realizedPnlUsd: number;
    wallets: Set<string>;
}

// ─── Service ─────────────────────────────────────────────────────

export class WalletAnalyzer {
    /**
     * Full wallet analysis combining bot detection, whale scoring,
     * PnL estimation, and behavior classification.
     *
     * Optionally accumulates per-token PnL into tokenPnlMap.
     */
    analyzeWallet(
        walletAddress: string,
        transactions: TransactionEntity[],
        tokenPnlMap?: Map<string, TokenProfitAccumulator>,
    ): WalletInsightRow {
        const ordered = [...transactions].sort(
            (a, b) => a.timestamp.getTime() - b.timestamp.getTime(),
        );

        const positions = new Map<string, { quantity: number; costUsd: number }>();
        const tokenSet = new Set<string>();
        const activeDays = new Set<string>();
        const intervalsMinutes: number[] = [];

        let prevMs: number | null = null;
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

        for (const tx of ordered) {
            txCount += 1;
            totalVolumeUsd += tx.amountUsd;
            largestTxUsd = Math.max(largestTxUsd, tx.amountUsd);
            if (tx.amountUsd < 10_000) smallTradeCount += 1;

            const ms = tx.timestamp.getTime();
            activeDays.add(tx.timestamp.toISOString().slice(0, 10));
            if (prevMs !== null) {
                const interval = (ms - prevMs) / (1000 * 60);
                if (interval > 0) intervalsMinutes.push(interval);
            }
            prevMs = ms;

            const leg = this.extractTradeLeg(tx);
            if (!leg) continue;

            tokenSet.add(leg.tokenMint);

            if (leg.side === 'BUY') {
                buyCount += 1;
                const pos = positions.get(leg.tokenMint) || { quantity: 0, costUsd: 0 };
                pos.quantity += leg.tokenAmount;
                pos.costUsd += leg.usdValue;
                positions.set(leg.tokenMint, pos);
                continue;
            }

            // SELL
            sellCount += 1;
            const pos = positions.get(leg.tokenMint);
            if (!pos || pos.quantity <= 0 || pos.costUsd <= 0) continue;

            const matched = Math.min(leg.tokenAmount, pos.quantity);
            if (matched <= 0) continue;

            const avgCost = pos.costUsd / pos.quantity;
            const cost = avgCost * matched;
            const proceeds = leg.usdValue * (matched / leg.tokenAmount);
            const tradePnl = proceeds - cost;

            realizedPnlUsd += tradePnl;
            matchedCostUsd += cost;
            closedTrades += 1;
            if (tradePnl > 0) winningTrades += 1;

            pos.quantity -= matched;
            pos.costUsd -= cost;
            if (pos.quantity <= 0.0000001 || pos.costUsd <= 0.01) {
                positions.delete(leg.tokenMint);
            }

            // Accumulate per-token PnL if requested
            if (tokenPnlMap) {
                const acc = tokenPnlMap.get(leg.tokenMint) || {
                    symbol: leg.tokenSymbol,
                    realizedPnlUsd: 0,
                    wallets: new Set<string>(),
                };
                if (!acc.symbol && leg.tokenSymbol) acc.symbol = leg.tokenSymbol;
                acc.realizedPnlUsd += tradePnl;
                acc.wallets.add(walletAddress);
                tokenPnlMap.set(leg.tokenMint, acc);
            }
        }

        const avgTxUsd = txCount > 0 ? totalVolumeUsd / txCount : 0;
        const activeDayCount = activeDays.size;

        const botScore = this.calculateBotScore({
            txCount,
            avgTxUsd,
            smallTradeCount,
            uniqueTokenCount: tokenSet.size,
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

        const isRealWhale =
            !isLikelyBot
            && whaleScore >= 55
            && totalVolumeUsd >= 250_000
            && avgTxUsd >= 15_000
            && txCount >= 5;

        const isHighProfitWallet =
            !isLikelyBot
            && closedTrades >= 3
            && realizedPnlUsd >= 10_000
            && winRate >= 0.5;

        return {
            walletAddress,
            txCount,
            totalVolumeUsd,
            avgTxUsd,
            largestTxUsd,
            uniqueTokenCount: tokenSet.size,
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

    // ─── Bot Detection ───────────────────────────────────────────

    /**
     * Calculate a bot-likelihood score (0–100) from transaction patterns.
     * Used by both real-time processing and batch analytics.
     */
    calculateBotScore(input: {
        txCount: number;
        avgTxUsd: number;
        smallTradeCount: number;
        uniqueTokenCount: number;
        buyCount: number;
        sellCount: number;
        intervalsMinutes: number[];
    }): number {
        const frequencyComponent = Math.min(35, (input.txCount / 30) * 35);

        const smallRatio = input.txCount > 0 ? input.smallTradeCount / input.txCount : 0;
        const smallTradeComponent = smallRatio * 20;

        const concentrationComponent =
            input.uniqueTokenCount <= 2 && input.txCount >= 12 ? 15
            : input.uniqueTokenCount <= 3 && input.txCount >= 20 ? 10
            : 0;

        let regularityComponent = 0;
        if (input.intervalsMinutes.length >= 4) {
            const cv = this.coefficientOfVariation(input.intervalsMinutes);
            if (cv < 0.35) regularityComponent = 20;
            else if (cv < 0.6) regularityComponent = 10;
        }

        const buySellBalance =
            input.buyCount > 0 && input.sellCount > 0
                ? Math.min(input.buyCount, input.sellCount) / Math.max(input.buyCount, input.sellCount)
                : 0;
        const churnComponent = buySellBalance >= 0.8 && input.txCount >= 20 ? 10 : 0;

        const sizePenalty = input.avgTxUsd >= 40_000 ? -15 : input.avgTxUsd >= 20_000 ? -7 : 0;

        return clamp(
            Math.round(
                frequencyComponent + smallTradeComponent + concentrationComponent
                + regularityComponent + churnComponent + sizePenalty,
            ),
            0,
            100,
        );
    }

    /**
     * Lightweight bot detection from raw transaction list.
     * Used during real-time whale upsert.
     */
    analyzeBotLikelihood(transactions: TransactionEntity[]): BotAnalysis {
        if (transactions.length < 2) {
            return { botScore: 0, isLikelyBot: false };
        }

        const ordered = [...transactions].sort(
            (a, b) => a.timestamp.getTime() - b.timestamp.getTime(),
        );

        let smallTradeCount = 0;
        const intervals: number[] = [];
        let prevMs: number | null = null;
        let buyCount = 0;
        let sellCount = 0;
        const tokenSet = new Set<string>();
        let totalVolumeUsd = 0;

        for (const tx of ordered) {
            totalVolumeUsd += tx.amountUsd;
            if (tx.amountUsd < 10_000) smallTradeCount++;
            if (tx.type === 'BUY') buyCount++;
            if (tx.type === 'SELL') sellCount++;

            if (tx.tokenMint) tokenSet.add(tx.tokenMint);
            if (tx.fromToken && tx.fromToken.mint !== SOL_MINT) tokenSet.add(tx.fromToken.mint);
            if (tx.toToken && tx.toToken.mint !== SOL_MINT) tokenSet.add(tx.toToken.mint);

            const ms = tx.timestamp.getTime();
            if (prevMs !== null) {
                const intervalMin = (ms - prevMs) / (1000 * 60);
                if (intervalMin > 0) intervals.push(intervalMin);
            }
            prevMs = ms;
        }

        const txCount = ordered.length;
        const avgTxUsd = txCount > 0 ? totalVolumeUsd / txCount : 0;

        const botScore = this.calculateBotScore({
            txCount,
            avgTxUsd,
            smallTradeCount,
            uniqueTokenCount: tokenSet.size,
            buyCount,
            sellCount,
            intervalsMinutes: intervals,
        });

        return { botScore, isLikelyBot: botScore >= 60 };
    }

    // ─── Whale Scoring ───────────────────────────────────────────

    /**
     * Whale quality score (0–100) for analytics reports.
     */
    calculateWhaleScore(input: {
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

        return clamp(
            Math.round(volumeScore + avgScore + largestScore + activityScore + profitScore - botPenalty),
            0,
            100,
        );
    }

    /**
     * Simpler whale score used during real-time transaction processing.
     */
    calculateSimpleWhaleScore(
        totalVolumeUsd: number,
        transactionCount: number,
        largestTransactionSol: number,
    ): number {
        const volumeScore = Math.min(50, Math.log10(Math.max(totalVolumeUsd, 1)) * 8.5);
        const activityScore = Math.min(20, Math.sqrt(transactionCount) * 4);
        const sizeScore = Math.min(30, (largestTransactionSol / 100) * 15);
        return Math.round(clamp(volumeScore + activityScore + sizeScore, 0, 100));
    }

    // ─── Behavior Classification ─────────────────────────────────

    classifyBehavior(transactions: TransactionEntity[]): WhaleEntity['behaviorTag'] {
        if (transactions.length < 3) return 'mixed';

        let buyVolume = 0;
        let sellVolume = 0;
        let buyCount = 0;
        let sellCount = 0;
        const tokensBought = new Set<string>();
        const tokensSold = new Set<string>();

        for (const tx of transactions) {
            if (tx.type === 'BUY') {
                buyVolume += tx.amountUsd;
                buyCount++;
                if (tx.tokenMint) tokensBought.add(tx.tokenMint);
                if (tx.toToken?.mint) tokensBought.add(tx.toToken.mint);
            } else if (tx.type === 'SELL') {
                sellVolume += tx.amountUsd;
                sellCount++;
                if (tx.tokenMint) tokensSold.add(tx.tokenMint);
                if (tx.fromToken?.mint) tokensSold.add(tx.fromToken.mint);
            }
        }

        const totalVolume = buyVolume + sellVolume;
        if (totalVolume <= 0) return 'mixed';

        const buyRatio = buyVolume / totalVolume;
        const sellRatio = sellVolume / totalVolume;

        const overlapTokens = [...tokensBought].filter((t) => tokensSold.has(t));
        const roundTripRatio =
            overlapTokens.length / Math.max(1, tokensBought.size + tokensSold.size);
        if (roundTripRatio >= 0.5 && buyCount >= 3 && sellCount >= 3) return 'flipper';
        if (buyRatio >= 0.75) return 'accumulator';
        if (sellRatio >= 0.75) return 'distributor';
        if (buyCount >= 3 && sellCount <= 1) return 'diamond-hands';

        return 'mixed';
    }

    // ─── PnL Estimation ──────────────────────────────────────────

    /**
     * FIFO-based realized PnL from SOL-paired swap legs.
     */
    estimatePnl(transactions: TransactionEntity[]): PnlAnalysis {
        const ordered = [...transactions].sort(
            (a, b) => a.timestamp.getTime() - b.timestamp.getTime(),
        );

        const positions = new Map<string, { quantity: number; costUsd: number }>();
        let closedTrades = 0;
        let winningTrades = 0;
        let realizedPnlUsd = 0;
        let matchedCostUsd = 0;

        for (const tx of ordered) {
            const from = tx.fromToken;
            const to = tx.toToken;
            if (!from || !to || tx.amountUsd <= 0) continue;

            const isSolFrom = from.mint === SOL_MINT || from.symbol?.toUpperCase() === 'SOL';
            const isSolTo = to.mint === SOL_MINT || to.symbol?.toUpperCase() === 'SOL';

            if (isSolFrom && !isSolTo && to.amount > 0) {
                // BUY
                const pos = positions.get(to.mint) || { quantity: 0, costUsd: 0 };
                pos.quantity += to.amount;
                pos.costUsd += tx.amountUsd;
                positions.set(to.mint, pos);
            } else if (isSolTo && !isSolFrom && from.amount > 0) {
                // SELL
                const pos = positions.get(from.mint);
                if (!pos || pos.quantity <= 0 || pos.costUsd <= 0) continue;

                const matched = Math.min(from.amount, pos.quantity);
                if (matched <= 0) continue;

                const avgCost = pos.costUsd / pos.quantity;
                const tradePnl = (tx.amountUsd * (matched / from.amount)) - (avgCost * matched);

                realizedPnlUsd += tradePnl;
                matchedCostUsd += avgCost * matched;
                closedTrades++;
                if (tradePnl > 0) winningTrades++;

                pos.quantity -= matched;
                pos.costUsd -= avgCost * matched;
                if (pos.quantity <= 0.0000001 || pos.costUsd <= 0.01) {
                    positions.delete(from.mint);
                }
            }
        }

        return {
            realizedPnlUsd,
            winRate: closedTrades > 0 ? winningTrades / closedTrades : 0,
            closedTrades,
            winningTrades,
            matchedCostUsd,
        };
    }

    // ─── Trade-Leg Extraction ────────────────────────────────────

    /**
     * Extract the directional trade leg (BUY or SELL) from a
     * SOL-paired swap transaction. Returns null for token-to-token
     * swaps or transactions without the required token data.
     */
    extractTradeLeg(transaction: TransactionEntity): TradeLeg | null {
        const from = transaction.fromToken;
        const to = transaction.toToken;

        if (from && to && transaction.amountUsd > 0) {
            if (this.isSolToken(from) && !this.isSolToken(to) && to.amount > 0) {
                return {
                    side: 'BUY',
                    tokenMint: to.mint,
                    tokenSymbol: to.symbol,
                    tokenAmount: to.amount,
                    usdValue: transaction.amountUsd,
                };
            }
            if (this.isSolToken(to) && !this.isSolToken(from) && from.amount > 0) {
                return {
                    side: 'SELL',
                    tokenMint: from.mint,
                    tokenSymbol: from.symbol,
                    tokenAmount: from.amount,
                    usdValue: transaction.amountUsd,
                };
            }
        }

        return null;
    }

    // ─── Helpers ─────────────────────────────────────────────────

    isSolToken(token?: TokenInfo): boolean {
        if (!token) return false;
        return token.mint === SOL_MINT || token.symbol?.toUpperCase() === 'SOL';
    }

    private coefficientOfVariation(values: number[]): number {
        if (values.length === 0) return 0;
        const mean = values.reduce((s, v) => s + v, 0) / values.length;
        if (mean <= 0) return 0;
        const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;
        return Math.sqrt(variance) / mean;
    }
}

// ─── Utility ─────────────────────────────────────────────────────

export function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}
