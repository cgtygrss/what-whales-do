/**
 * Build Whale Moves Use Case
 *
 * Short-horizon view of recent whale activity: their individual
 * trades sorted by recency with net flow calculation.
 */

import { ITransactionRepository } from '../../domain/ports';
import { WalletAnalyzer, TokenProfitAccumulator } from '../../domain/services';
import { WhaleMovesInput, WhaleMovesReport, WhaleMove } from '../dto/wallet-insight.dto';
import { MemoryCache } from '../../infrastructure/cache/memory-cache';
import { TransactionEntity } from '../../shared/types';
import { clamp } from '../../domain/services';

const SHORT_TTL_MS = 90_000;

export class BuildWhaleMovesUseCase {
    constructor(
        private readonly transactionRepository: ITransactionRepository,
        private readonly walletAnalyzer: WalletAnalyzer,
        private readonly cache: MemoryCache,
    ) {}

    async execute(input: WhaleMovesInput = {}): Promise<WhaleMovesReport> {
        const hours = clamp(Math.floor(input.hours ?? 24), 1, 48);
        const limit = clamp(Math.floor(input.limit ?? 15), 1, 30);
        const maxTx = clamp(Math.floor(input.maxTransactions ?? 5000), 200, 20_000);
        const key = `whalemoves:${hours}:${limit}:${maxTx}`;
        return this.cache.getOrSet(key, SHORT_TTL_MS, () => this.build(hours, limit, maxTx));
    }

    private async build(hours: number, limit: number, maxTx: number): Promise<WhaleMovesReport> {
        const since = new Date(Date.now() - hours * 3_600_000);
        const transactions = await this.transactionRepository.getByTimeRange(since, undefined, maxTx);

        if (transactions.length === 0) {
            return { generatedAt: new Date(), periodHours: hours, totalMoves: 0, uniqueWhales: 0, netFlowUsd: 0, moves: [] };
        }

        // Identify whale wallets
        const byWallet = new Map<string, TransactionEntity[]>();
        for (const tx of transactions) {
            const b = byWallet.get(tx.walletAddress) ?? [];
            b.push(tx);
            byWallet.set(tx.walletAddress, b);
        }

        const whaleAddresses = new Set<string>();
        for (const [addr, txs] of byWallet) {
            const row = this.walletAnalyzer.analyzeWallet(addr, txs, new Map<string, TokenProfitAccumulator>());
            if (!row.isLikelyBot && (
                row.isRealWhale
                || (row.totalVolumeUsd >= 100_000 && row.avgTxUsd >= 10_000)
                || row.largestTxUsd >= 50_000
            )) {
                whaleAddresses.add(addr);
            }
        }

        const sorted = [...transactions]
            .filter((tx) => whaleAddresses.has(tx.walletAddress))
            .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

        const moves: WhaleMove[] = [];
        let buyFlowUsd = 0;
        let sellFlowUsd = 0;

        for (const tx of sorted) {
            const leg = this.walletAnalyzer.extractTradeLeg(tx);
            if (leg) { leg.side === 'BUY' ? (buyFlowUsd += leg.usdValue) : (sellFlowUsd += leg.usdValue); }

            moves.push({
                walletAddress: tx.walletAddress,
                type: tx.type as 'BUY' | 'SELL' | 'SWAP',
                tokenSymbol: leg?.tokenSymbol ?? tx.tokenSymbol,
                tokenMint: leg?.tokenMint ?? tx.tokenMint,
                amountUsd: tx.amountUsd,
                amountSol: tx.amountSol,
                timestamp: tx.timestamp,
                signature: tx.signature,
            });

            if (moves.length >= limit) break;
        }

        return {
            generatedAt: new Date(), periodHours: hours,
            totalMoves: sorted.length, uniqueWhales: whaleAddresses.size,
            netFlowUsd: buyFlowUsd - sellFlowUsd, moves,
        };
    }
}
