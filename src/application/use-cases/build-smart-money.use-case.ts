/**
 * Build Smart Money Consensus Use Case
 *
 * Identifies "smart wallets" (profitable, non-bot) and tracks their
 * token-level activity to surface consensus trades.
 */

import { ITransactionRepository } from '../../domain/ports';
import { WalletAnalyzer, TokenProfitAccumulator, WalletInsightRow } from '../../domain/services';
import { InsightsInput, SmartMoneyConsensusReport, SmartMoneyTokenEntry } from '../dto/wallet-insight.dto';
import { MemoryCache } from '../../infrastructure/cache/memory-cache';
import { TransactionEntity } from '../../shared/types';
import { clamp } from '../../domain/services';

const DAY_MS = 86_400_000;
const REPORT_TTL_MS = 120_000;

export class BuildSmartMoneyUseCase {
    constructor(
        private readonly transactionRepository: ITransactionRepository,
        private readonly walletAnalyzer: WalletAnalyzer,
        private readonly cache: MemoryCache,
    ) {}

    async execute(input: InsightsInput = {}): Promise<SmartMoneyConsensusReport> {
        const days = clamp(Math.floor(input.days ?? 1), 1, 30);
        const topN = clamp(Math.floor(input.topN ?? 10), 1, 20);
        const maxTx = clamp(Math.floor(input.maxTransactions ?? 7000), 200, 20_000);
        const key = `smartmoney:${days}:${topN}:${maxTx}`;
        return this.cache.getOrSet(key, REPORT_TTL_MS, () => this.build(days, topN, maxTx));
    }

    private async build(days: number, topN: number, maxTx: number): Promise<SmartMoneyConsensusReport> {
        const since = new Date(Date.now() - days * DAY_MS);
        const transactions = await this.transactionRepository.getByTimeRange(since, undefined, maxTx);

        if (transactions.length === 0) {
            return { generatedAt: new Date(), periodDays: days, smartWalletsUsed: 0, tokensAnalyzed: 0, tokens: [] };
        }

        const byWallet = this.groupByWallet(transactions);

        // 1 — Identify smart wallets
        const dummyPnl = new Map<string, TokenProfitAccumulator>();
        const walletAnalysis = new Map<string, WalletInsightRow>();
        const smartWallets = new Set<string>();

        for (const [addr, txs] of byWallet) {
            const row = this.walletAnalyzer.analyzeWallet(addr, txs, dummyPnl);
            walletAnalysis.set(addr, row);
            if (!row.isLikelyBot && row.closedTrades >= 2 && row.winRate >= 0.45 && row.realizedPnlUsd > 0) {
                smartWallets.add(addr);
            }
        }

        if (smartWallets.size === 0) {
            return { generatedAt: new Date(), periodDays: days, smartWalletsUsed: 0, tokensAnalyzed: 0, tokens: [] };
        }

        // 2 — Token-level activity for smart wallets
        const tokenMap = new Map<string, {
            symbol?: string; smartWallets: Set<string>;
            buyVolumeUsd: number; sellVolumeUsd: number;
            pnlSum: number; pnlCount: number;
        }>();
        const smartWalletTokenVol = new Map<string, { tokens: Map<string, number>; total: number }>();

        for (const tx of transactions) {
            if (!smartWallets.has(tx.walletAddress)) continue;
            const leg = this.walletAnalyzer.extractTradeLeg(tx);
            if (!leg) continue;

            const entry = tokenMap.get(leg.tokenMint) ?? {
                symbol: leg.tokenSymbol, smartWallets: new Set(), buyVolumeUsd: 0, sellVolumeUsd: 0, pnlSum: 0, pnlCount: 0,
            };
            if (!entry.symbol && leg.tokenSymbol) entry.symbol = leg.tokenSymbol;
            entry.smartWallets.add(tx.walletAddress);
            leg.side === 'BUY' ? (entry.buyVolumeUsd += leg.usdValue) : (entry.sellVolumeUsd += leg.usdValue);
            tokenMap.set(leg.tokenMint, entry);

            const wVol = smartWalletTokenVol.get(tx.walletAddress) ?? { tokens: new Map(), total: 0 };
            wVol.tokens.set(leg.tokenMint, (wVol.tokens.get(leg.tokenMint) ?? 0) + leg.usdValue);
            wVol.total += leg.usdValue;
            smartWalletTokenVol.set(tx.walletAddress, wVol);
        }

        // 3 — Distribute PnL
        for (const addr of smartWallets) {
            const row = walletAnalysis.get(addr);
            const wVol = smartWalletTokenVol.get(addr);
            if (!row || !wVol || wVol.total <= 0) continue;
            for (const [mint, vol] of wVol.tokens) {
                const entry = tokenMap.get(mint);
                if (entry) { entry.pnlSum += row.realizedPnlUsd * (vol / wVol.total); entry.pnlCount++; }
            }
        }

        // 4 — Build result
        const tokens: SmartMoneyTokenEntry[] = Array.from(tokenMap.entries())
            .filter(([, s]) => s.smartWallets.size >= 2)
            .map(([mint, s]) => {
                const netFlow = s.buyVolumeUsd - s.sellVolumeUsd;
                const total = s.buyVolumeUsd + s.sellVolumeUsd;
                const ratio = total > 0 ? netFlow / total : 0;
                const conviction: SmartMoneyTokenEntry['conviction'] =
                    ratio >= 0.4 ? 'STRONG_BUY' : ratio >= 0.15 ? 'BUY' : ratio <= -0.4 ? 'STRONG_SELL' : ratio <= -0.15 ? 'SELL' : 'NEUTRAL';
                return {
                    mint, symbol: s.symbol, smartWalletCount: s.smartWallets.size,
                    totalBuyVolumeUsd: s.buyVolumeUsd, totalSellVolumeUsd: s.sellVolumeUsd,
                    netFlowUsd: netFlow, avgSmartWalletPnl: s.pnlCount > 0 ? s.pnlSum / s.pnlCount : 0,
                    conviction,
                };
            })
            .sort((a, b) => b.smartWalletCount - a.smartWalletCount || b.netFlowUsd - a.netFlowUsd)
            .slice(0, topN);

        return { generatedAt: new Date(), periodDays: days, smartWalletsUsed: smartWallets.size, tokensAnalyzed: tokenMap.size, tokens };
    }

    private groupByWallet(txs: TransactionEntity[]): Map<string, TransactionEntity[]> {
        const map = new Map<string, TransactionEntity[]>();
        for (const tx of txs) {
            const b = map.get(tx.walletAddress) ?? [];
            b.push(tx);
            map.set(tx.walletAddress, b);
        }
        return map;
    }
}
