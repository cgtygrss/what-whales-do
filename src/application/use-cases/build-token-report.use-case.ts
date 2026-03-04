/**
 * Build Token Report Use Case
 *
 * Deep-dive analysis on a specific token: volume, flow, top wallets,
 * whale participation, and profitability.
 */

import { ITransactionRepository } from '../../domain/ports';
import { WalletAnalyzer, TokenProfitAccumulator } from '../../domain/services';
import { TokenReportInput, TokenReport, TokenTopWallet } from '../dto/wallet-insight.dto';
import { MemoryCache } from '../../infrastructure/cache/memory-cache';
import { TransactionEntity } from '../../shared/types';
import { clamp } from '../../domain/services';

const DAY_MS = 86_400_000;
const REPORT_TTL_MS = 120_000;

export class BuildTokenReportUseCase {
    constructor(
        private readonly transactionRepository: ITransactionRepository,
        private readonly walletAnalyzer: WalletAnalyzer,
        private readonly cache: MemoryCache,
    ) {}

    async execute(input: TokenReportInput): Promise<TokenReport | null> {
        const days = clamp(Math.floor(input.days ?? 7), 1, 30);
        const topN = clamp(Math.floor(input.topN ?? 5), 1, 10);
        const maxTx = clamp(Math.floor(input.maxTransactions ?? 7000), 200, 20_000);
        const query = input.tokenQuery.trim();
        const key = `token:${query.toLowerCase()}:${days}:${topN}:${maxTx}`;

        return this.cache.getOrSet(key, REPORT_TTL_MS, () => this.build(query, days, topN, maxTx));
    }

    private async build(query: string, days: number, topN: number, maxTx: number): Promise<TokenReport | null> {
        const since = new Date(Date.now() - days * DAY_MS);
        const transactions = await this.transactionRepository.getByTimeRange(since, undefined, maxTx);

        // Match by symbol or mint address
        const isAddress = /^[A-Za-z0-9]{32,44}$/.test(query);
        const matchingTxs: TransactionEntity[] = [];
        let resolvedMint = '';
        let resolvedSymbol: string | undefined;

        for (const tx of transactions) {
            const leg = this.walletAnalyzer.extractTradeLeg(tx);
            if (!leg) continue;
            const symbolMatch = !isAddress && leg.tokenSymbol?.toUpperCase() === query.toUpperCase();
            const mintMatch = isAddress && leg.tokenMint === query;
            if (symbolMatch || mintMatch) {
                matchingTxs.push(tx);
                if (!resolvedMint) resolvedMint = leg.tokenMint;
                if (!resolvedSymbol && leg.tokenSymbol) resolvedSymbol = leg.tokenSymbol;
            }
        }

        if (matchingTxs.length === 0 || !resolvedMint) return null;

        // Wallet-level analysis for whale/profit flags
        const allByWallet = new Map<string, TransactionEntity[]>();
        for (const tx of transactions) {
            const b = allByWallet.get(tx.walletAddress) ?? [];
            b.push(tx);
            allByWallet.set(tx.walletAddress, b);
        }

        const whaleWallets = new Set<string>();
        const profitableWallets = new Set<string>();
        for (const [addr, txs] of allByWallet) {
            const row = this.walletAnalyzer.analyzeWallet(addr, txs, new Map<string, TokenProfitAccumulator>());
            if (row.isRealWhale) whaleWallets.add(addr);
            if (row.isHighProfitWallet) profitableWallets.add(addr);
        }

        // Per-wallet stats for matched token
        const walletStats = new Map<string, { buyVolumeUsd: number; sellVolumeUsd: number; txCount: number }>();
        let totalVolumeUsd = 0, buyVolumeUsd = 0, sellVolumeUsd = 0, largestTxUsd = 0;

        for (const tx of matchingTxs) {
            const leg = this.walletAnalyzer.extractTradeLeg(tx);
            if (!leg) continue;
            totalVolumeUsd += leg.usdValue;
            largestTxUsd = Math.max(largestTxUsd, leg.usdValue);
            leg.side === 'BUY' ? (buyVolumeUsd += leg.usdValue) : (sellVolumeUsd += leg.usdValue);

            const ws = walletStats.get(tx.walletAddress) ?? { buyVolumeUsd: 0, sellVolumeUsd: 0, txCount: 0 };
            ws.txCount++;
            leg.side === 'BUY' ? (ws.buyVolumeUsd += leg.usdValue) : (ws.sellVolumeUsd += leg.usdValue);
            walletStats.set(tx.walletAddress, ws);
        }

        const topWallets: TokenTopWallet[] = Array.from(walletStats.entries())
            .map(([addr, s]) => ({
                walletAddress: addr, buyVolumeUsd: s.buyVolumeUsd, sellVolumeUsd: s.sellVolumeUsd,
                netFlowUsd: s.buyVolumeUsd - s.sellVolumeUsd, txCount: s.txCount,
                isWhale: whaleWallets.has(addr), isProfitable: profitableWallets.has(addr),
            }))
            .sort((a, b) => (b.buyVolumeUsd + b.sellVolumeUsd) - (a.buyVolumeUsd + a.sellVolumeUsd))
            .slice(0, topN);

        let whaleWalletCount = 0;
        for (const addr of walletStats.keys()) { if (whaleWallets.has(addr)) whaleWalletCount++; }

        return {
            mint: resolvedMint, symbol: resolvedSymbol, generatedAt: new Date(), periodDays: days,
            totalVolumeUsd, buyVolumeUsd, sellVolumeUsd, netFlowUsd: buyVolumeUsd - sellVolumeUsd,
            uniqueWallets: walletStats.size, totalTransactions: matchingTxs.length,
            whaleWalletCount, avgTxSizeUsd: matchingTxs.length > 0 ? totalVolumeUsd / matchingTxs.length : 0,
            largestTxUsd,
            buyToSellRatio: sellVolumeUsd > 0 ? buyVolumeUsd / sellVolumeUsd : buyVolumeUsd > 0 ? Infinity : 0,
            topWallets,
        };
    }
}
