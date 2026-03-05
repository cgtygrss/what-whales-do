/**
 * Build Dump Warnings Use Case
 *
 * Identifies tokens where whale/profitable wallets are net selling,
 * signalling potential dump risk.
 */

import { ITransactionRepository } from '../../domain/ports';
import { WalletAnalyzer, TokenProfitAccumulator } from '../../domain/services';
import { DumpWarningsInput, DumpWarningsReport, DumpWarningToken } from '../dto/wallet-insight.dto';
import { MemoryCache } from '../../infrastructure/cache/memory-cache';
import { TransactionEntity } from '../../shared/types';
import { clamp } from '../../domain/services';

const SHORT_TTL_MS = 90_000;

export class BuildDumpWarningsUseCase {
    constructor(
        private readonly transactionRepository: ITransactionRepository,
        private readonly walletAnalyzer: WalletAnalyzer,
        private readonly cache: MemoryCache,
    ) {}

    async execute(input: DumpWarningsInput = {}): Promise<DumpWarningsReport> {
        const hours = clamp(Math.floor(input.hours ?? 24), 1, 72);
        const topN = clamp(Math.floor(input.topN ?? 5), 1, 50);
        const maxTx = clamp(Math.floor(input.maxTransactions ?? 8000), 200, 20_000);
        const key = `dumpWarnings:${hours}:${topN}:${maxTx}`;
        return this.cache.getOrSet(key, SHORT_TTL_MS, () => this.build(hours, topN, maxTx));
    }

    private async build(hours: number, topN: number, maxTx: number): Promise<DumpWarningsReport> {
        const since = new Date(Date.now() - hours * 3_600_000);
        const transactions = await this.transactionRepository.getByTimeRange(since, undefined, maxTx);

        if (transactions.length === 0) {
            return { generatedAt: new Date(), periodHours: hours, tokensScanned: 0, dumpingTokens: [] };
        }

        const byWallet = new Map<string, TransactionEntity[]>();
        for (const tx of transactions) {
            const b = byWallet.get(tx.walletAddress) ?? [];
            b.push(tx);
            byWallet.set(tx.walletAddress, b);
        }

        const tokenDataMap = new Map<string, {
            symbol?: string; buyVolumeUsd: number; sellVolumeUsd: number; whaleSellers: Set<string>;
        }>();

        const dummyPnl = new Map<string, TokenProfitAccumulator>();
        for (const [addr, txs] of byWallet) {
            const row = this.walletAnalyzer.analyzeWallet(addr, txs, dummyPnl);
            const isWhale = row.isRealWhale || row.isHighProfitWallet;

            for (const tx of txs) {
                const leg = this.walletAnalyzer.extractTradeLeg(tx);
                if (!leg) continue;

                const d = tokenDataMap.get(leg.tokenMint) ?? {
                    symbol: leg.tokenSymbol, buyVolumeUsd: 0, sellVolumeUsd: 0, whaleSellers: new Set(),
                };
                if (leg.side === 'BUY') { d.buyVolumeUsd += leg.usdValue; }
                else { d.sellVolumeUsd += leg.usdValue; if (isWhale) d.whaleSellers.add(addr); }
                tokenDataMap.set(leg.tokenMint, d);
            }
        }

        const dumpingTokens: DumpWarningToken[] = [];
        for (const [mint, d] of tokenDataMap) {
            if (d.whaleSellers.size > 0 && d.sellVolumeUsd > d.buyVolumeUsd) {
                dumpingTokens.push({
                    mint, symbol: d.symbol, buyVolumeUsd: d.buyVolumeUsd,
                    sellVolumeUsd: d.sellVolumeUsd, netFlowUsd: d.buyVolumeUsd - d.sellVolumeUsd,
                    whaleSellersCount: d.whaleSellers.size,
                });
            }
        }

        dumpingTokens.sort((a, b) => a.netFlowUsd - b.netFlowUsd);

        return {
            generatedAt: new Date(), periodHours: hours,
            tokensScanned: tokenDataMap.size,
            dumpingTokens: dumpingTokens.slice(0, topN),
        };
    }
}
