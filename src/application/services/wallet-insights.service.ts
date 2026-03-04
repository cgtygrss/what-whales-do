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
    likelyBots: number;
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
                likelyBots: 0,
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

        for (const transaction of transactions) {
            const bucket = byWallet.get(transaction.walletAddress);
            if (bucket) {
                bucket.push(transaction);
            } else {
                byWallet.set(transaction.walletAddress, [transaction]);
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

        const topWhales = walletRows
            .filter(row => row.isRealWhale)
            .sort((left, right) => {
                if (right.whaleScore !== left.whaleScore) {
                    return right.whaleScore - left.whaleScore;
                }
                return right.totalVolumeUsd - left.totalVolumeUsd;
            })
            .slice(0, topN);

        const topProfitWallets = walletRows
            .filter(row => row.isHighProfitWallet)
            .sort((left, right) => {
                if (right.realizedPnlUsd !== left.realizedPnlUsd) {
                    return right.realizedPnlUsd - left.realizedPnlUsd;
                }
                return right.realizedRoiPct - left.realizedRoiPct;
            })
            .slice(0, topN);

        const topProfitTokens = Array.from(tokenPnlMap.entries())
            .map(([mint, stats]) => ({
                mint,
                symbol: stats.symbol,
                realizedPnlUsd: stats.realizedPnlUsd,
                walletCount: stats.wallets.size,
            }))
            .filter(token => token.realizedPnlUsd > 0)
            .sort((left, right) => right.realizedPnlUsd - left.realizedPnlUsd)
            .slice(0, topN);

        return {
            generatedAt: new Date(),
            periodDays: days,
            scannedTransactions: transactions.length,
            scannedWallets: byWallet.size,
            likelyBots,
            buyFlowUsd,
            sellFlowUsd,
            netFlowUsd: buyFlowUsd - sellFlowUsd,
            topWhales,
            topProfitWallets,
            topProfitTokens,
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
