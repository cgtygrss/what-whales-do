/**
 * Build Alpha Tokens Use Case
 *
 * Surfaces tokens where smart-money wallets are accumulating:
 * high concentration, buying momentum, exclusivity.
 */

import { ITransactionRepository } from '../../domain/ports';
import { WalletAnalyzer, TokenProfitAccumulator } from '../../domain/services';
import { AlphaTokensInput, AlphaReport, AlphaToken } from '../dto/wallet-insight.dto';
import { MemoryCache } from '../../infrastructure/cache/memory-cache';
import { TransactionEntity } from '../../shared/types';
import { clamp } from '../../domain/services';

const DAY_MS = 86_400_000;
const REPORT_TTL_MS = 120_000;

export class BuildAlphaTokensUseCase {
    constructor(
        private readonly transactionRepository: ITransactionRepository,
        private readonly walletAnalyzer: WalletAnalyzer,
        private readonly cache: MemoryCache,
    ) {}

    async execute(input: AlphaTokensInput = {}): Promise<AlphaReport> {
        const days = clamp(Math.floor(input.days ?? 1), 1, 14);
        const topN = clamp(Math.floor(input.topN ?? 8), 1, 15);
        const maxTx = clamp(Math.floor(input.maxTransactions ?? 7000), 200, 20_000);
        const key = `alpha:${days}:${topN}:${maxTx}`;
        return this.cache.getOrSet(key, REPORT_TTL_MS, () => this.build(days, topN, maxTx));
    }

    private async build(days: number, topN: number, maxTx: number): Promise<AlphaReport> {
        const since = new Date(Date.now() - days * DAY_MS);
        const transactions = await this.transactionRepository.getByTimeRange(since, undefined, maxTx);

        if (transactions.length === 0) {
            return { generatedAt: new Date(), periodDays: days, tokensScanned: 0, alphaTokens: [] };
        }

        // 1 — Identify smart wallets
        const byWallet = new Map<string, TransactionEntity[]>();
        for (const tx of transactions) {
            const b = byWallet.get(tx.walletAddress) ?? [];
            b.push(tx);
            byWallet.set(tx.walletAddress, b);
        }

        const smartWallets = new Set<string>();
        for (const [addr, txs] of byWallet) {
            const row = this.walletAnalyzer.analyzeWallet(addr, txs, new Map<string, TokenProfitAccumulator>());
            if (!row.isLikelyBot && row.closedTrades >= 2 && row.winRate >= 0.4 && row.realizedPnlUsd > 0) {
                smartWallets.add(addr);
            }
        }

        // 2 — Token-level activity
        const midpoint = new Date(Date.now() - (days * DAY_MS) / 2);
        const tokenActivity = new Map<string, {
            symbol?: string; allWallets: Set<string>; smartWallets: Set<string>;
            smartBuyVolume: number; smartSellVolume: number; totalBuyVolume: number;
            firstSeenAt: Date; recentBuyVolume: number; olderBuyVolume: number;
        }>();

        for (const tx of transactions) {
            const leg = this.walletAnalyzer.extractTradeLeg(tx);
            if (!leg) continue;

            const e = tokenActivity.get(leg.tokenMint) ?? {
                symbol: leg.tokenSymbol, allWallets: new Set(), smartWallets: new Set(),
                smartBuyVolume: 0, smartSellVolume: 0, totalBuyVolume: 0,
                firstSeenAt: tx.timestamp, recentBuyVolume: 0, olderBuyVolume: 0,
            };
            if (!e.symbol && leg.tokenSymbol) e.symbol = leg.tokenSymbol;
            e.allWallets.add(tx.walletAddress);
            if (tx.timestamp < e.firstSeenAt) e.firstSeenAt = tx.timestamp;

            if (smartWallets.has(tx.walletAddress)) {
                e.smartWallets.add(tx.walletAddress);
                leg.side === 'BUY' ? (e.smartBuyVolume += leg.usdValue) : (e.smartSellVolume += leg.usdValue);
            }

            if (leg.side === 'BUY') {
                e.totalBuyVolume += leg.usdValue;
                tx.timestamp >= midpoint ? (e.recentBuyVolume += leg.usdValue) : (e.olderBuyVolume += leg.usdValue);
            }

            tokenActivity.set(leg.tokenMint, e);
        }

        // 3 — Score
        const alphaTokens: AlphaToken[] = [];
        for (const [mint, s] of tokenActivity) {
            if (s.smartWallets.size === 0 || s.smartBuyVolume <= 0) continue;
            if (s.smartSellVolume > s.smartBuyVolume) continue;

            const walletConcentration = s.allWallets.size > 0 ? s.smartWallets.size / s.allWallets.size : 0;
            const recentBuyMomentum = s.olderBuyVolume > 0 ? s.recentBuyVolume / s.olderBuyVolume : s.recentBuyVolume > 0 ? 3.0 : 0;

            const concentrationScore = Math.min(30, walletConcentration * 100);
            const momentumScore = Math.min(25, recentBuyMomentum * 8);
            const smartCountScore = Math.min(20, s.smartWallets.size * 5);
            const exclusivityScore = s.allWallets.size <= 5 ? 25 : s.allWallets.size <= 10 ? 15 : s.allWallets.size <= 20 ? 8 : 0;

            const alphaScore = clamp(Math.round(concentrationScore + momentumScore + smartCountScore + exclusivityScore), 0, 100);
            if (alphaScore < 20) continue;

            alphaTokens.push({
                mint, symbol: s.symbol, smartMoneyBuyVolume: s.smartBuyVolume,
                smartMoneyWallets: s.smartWallets.size, totalWallets: s.allWallets.size,
                walletConcentration, avgEntryUsd: s.smartBuyVolume / s.smartWallets.size,
                firstSeenAt: s.firstSeenAt, recentBuyMomentum, alphaScore,
            });
        }

        alphaTokens.sort((a, b) => b.alphaScore - a.alphaScore);
        return { generatedAt: new Date(), periodDays: days, tokensScanned: tokenActivity.size, alphaTokens: alphaTokens.slice(0, topN) };
    }
}
