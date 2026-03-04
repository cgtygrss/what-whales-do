/**
 * Build Insights Report Use Case
 *
 * Scans recent transactions, groups by wallet, delegates per-wallet
 * analysis to WalletAnalyzer, and returns an aggregated report of
 * whales, profitable wallets, and profitable tokens.
 */

import { ITransactionRepository } from '../../domain/ports';
import { WalletAnalyzer, TokenProfitAccumulator, WalletInsightRow } from '../../domain/services';
import {
    InsightsInput,
    WalletInsightsReport,
    TokenProfitInsight,
} from '../dto/wallet-insight.dto';
import { MemoryCache } from '../../infrastructure/cache/memory-cache';
import { TransactionEntity } from '../../shared/types';
import { clamp } from '../../domain/services';

const DAY_MS = 86_400_000;
const REPORT_TTL_MS = 120_000;

export class BuildInsightsReportUseCase {
    constructor(
        private readonly transactionRepository: ITransactionRepository,
        private readonly walletAnalyzer: WalletAnalyzer,
        private readonly cache: MemoryCache,
    ) {}

    async execute(input: InsightsInput = {}): Promise<WalletInsightsReport> {
        const days = clamp(Math.floor(input.days ?? 7), 1, 30);
        const topN = clamp(Math.floor(input.topN ?? 5), 1, 10);
        const maxTx = clamp(Math.floor(input.maxTransactions ?? 5000), 200, 20_000);
        const key = `report:${days}:${topN}:${maxTx}`;

        return this.cache.getOrSet(key, REPORT_TTL_MS, () => this.build(days, topN, maxTx));
    }

    private async build(days: number, topN: number, maxTx: number): Promise<WalletInsightsReport> {
        const since = new Date(Date.now() - days * DAY_MS);
        const transactions = await this.transactionRepository.getByTimeRange(since, undefined, maxTx);

        if (transactions.length === 0) {
            return this.emptyReport(days);
        }

        const byWallet = new Map<string, TransactionEntity[]>();
        let buyFlowUsd = 0;
        let sellFlowUsd = 0;
        let oldestAt: Date | undefined;
        let newestAt: Date | undefined;

        for (const tx of transactions) {
            const bucket = byWallet.get(tx.walletAddress) ?? [];
            bucket.push(tx);
            byWallet.set(tx.walletAddress, bucket);

            if (!oldestAt || tx.timestamp < oldestAt) oldestAt = tx.timestamp;
            if (!newestAt || tx.timestamp > newestAt) newestAt = tx.timestamp;

            const leg = this.walletAnalyzer.extractTradeLeg(tx);
            if (leg) { leg.side === 'BUY' ? (buyFlowUsd += leg.usdValue) : (sellFlowUsd += leg.usdValue); }
        }

        const tokenPnlMap = new Map<string, TokenProfitAccumulator>();
        const rows: WalletInsightRow[] = [];
        let likelyBots = 0;

        for (const [addr, txs] of byWallet) {
            const row = this.walletAnalyzer.analyzeWallet(addr, txs, tokenPnlMap);
            rows.push(row);
            if (row.isLikelyBot) likelyBots++;
        }

        const realWhales = rows.filter((r) => r.isRealWhale).sort((a, b) => b.whaleScore - a.whaleScore || b.totalVolumeUsd - a.totalVolumeUsd);
        const highProfit = rows.filter((r) => r.isHighProfitWallet).sort((a, b) => b.realizedPnlUsd - a.realizedPnlUsd || b.realizedRoiPct - a.realizedRoiPct);

        const profitableTokens: TokenProfitInsight[] = Array.from(tokenPnlMap.entries())
            .map(([mint, s]) => ({ mint, symbol: s.symbol, realizedPnlUsd: s.realizedPnlUsd, walletCount: s.wallets.size }))
            .filter((t) => t.realizedPnlUsd > 0)
            .sort((a, b) => b.realizedPnlUsd - a.realizedPnlUsd);

        return {
            generatedAt: new Date(),
            periodDays: days,
            scannedTransactions: transactions.length,
            scannedWallets: byWallet.size,
            sampledAtLimit: transactions.length >= maxTx,
            oldestTransactionAt: oldestAt,
            newestTransactionAt: newestAt,
            likelyBots,
            realWhaleCount: realWhales.length,
            highProfitWalletCount: highProfit.length,
            profitableTokenCount: profitableTokens.length,
            buyFlowUsd,
            sellFlowUsd,
            netFlowUsd: buyFlowUsd - sellFlowUsd,
            topWhales: realWhales.slice(0, topN),
            topProfitWallets: highProfit.slice(0, topN),
            topProfitTokens: profitableTokens.slice(0, topN),
        };
    }

    private emptyReport(days: number): WalletInsightsReport {
        return {
            generatedAt: new Date(), periodDays: days,
            scannedTransactions: 0, scannedWallets: 0, sampledAtLimit: false,
            likelyBots: 0, realWhaleCount: 0, highProfitWalletCount: 0,
            profitableTokenCount: 0, buyFlowUsd: 0, sellFlowUsd: 0, netFlowUsd: 0,
            topWhales: [], topProfitWallets: [], topProfitTokens: [],
        };
    }
}
