/**
 * Human Transaction Filter Service
 * Scores wallet behavior in a rolling window to suppress likely bot activity.
 */

import { AntiBotConfig, ParsedTransactionDTO, TokenInfo } from '../../shared/types';

const SOL_MINT = 'So11111111111111111111111111111111111111112';

export interface HumanFilterActivityRecord {
    timestampMs: number;
    amountUsd: number;
    type: 'BUY' | 'SELL' | 'SWAP';
    tokenMint?: string;
}

export interface HumanFilterWalletState {
    records: HumanFilterActivityRecord[];
    lastUpdatedMs: number;
}

export interface HumanTransactionFilterStateStore {
    get(walletAddress: string): Promise<HumanFilterWalletState | null>;
    set(walletAddress: string, state: HumanFilterWalletState): Promise<void>;
}

export interface HumanFilterDecision {
    isHuman: boolean;
    botScore: number;
    sampleCount: number;
}

export class HumanTransactionFilterService {
    private readonly behaviorByWallet = new Map<string, HumanFilterWalletState>();
    private readonly windowMs: number;

    constructor(
        private readonly config: AntiBotConfig,
        private readonly stateStore?: HumanTransactionFilterStateStore
    ) {
        this.windowMs = Math.max(1, config.windowMinutes) * 60 * 1000;
    }

    async evaluateTransaction(tx: ParsedTransactionDTO): Promise<HumanFilterDecision> {
        if (!this.config.enabled) {
            return { isHuman: true, botScore: 0, sampleCount: 0 };
        }

        const walletAddress = tx.walletAddress;
        const timestampMs = tx.timestamp.getTime();

        const state = await this.loadWalletState(walletAddress, timestampMs);

        this.pruneOldRecords(state, timestampMs);

        state.records.push({
            timestampMs,
            amountUsd: tx.amountUsd,
            type: tx.type,
            tokenMint: this.extractTradeTokenMint(tx),
        });

        state.lastUpdatedMs = timestampMs;
        this.enforceMaxSamples(state);
        this.behaviorByWallet.set(walletAddress, state);
        await this.persistWalletState(walletAddress, state);

        this.cleanupStaleWallets(timestampMs);

        const sampleCount = state.records.length;
        const botScore = this.calculateBotScore(state.records);

        const isLikelyBot = sampleCount >= this.config.minSamples
            && botScore >= this.config.scoreThreshold;

        return {
            isHuman: !isLikelyBot,
            botScore,
            sampleCount,
        };
    }

    private async loadWalletState(
        walletAddress: string,
        nowMs: number
    ): Promise<HumanFilterWalletState> {
        const inMemory = this.behaviorByWallet.get(walletAddress);
        if (inMemory) {
            return inMemory;
        }

        if (this.stateStore) {
            const fromStore = await this.stateStore.get(walletAddress);
            if (fromStore) {
                this.behaviorByWallet.set(walletAddress, fromStore);
                return fromStore;
            }
        }

        return {
            records: [],
            lastUpdatedMs: nowMs,
        };
    }

    private async persistWalletState(
        walletAddress: string,
        state: HumanFilterWalletState
    ): Promise<void> {
        if (!this.stateStore) {
            return;
        }

        await this.stateStore.set(walletAddress, state);
    }

    private pruneOldRecords(state: HumanFilterWalletState, nowMs: number): void {
        const cutoff = nowMs - this.windowMs;
        state.records = state.records.filter(record => record.timestampMs >= cutoff);
    }

    private enforceMaxSamples(state: HumanFilterWalletState): void {
        if (state.records.length <= this.config.maxSamples) {
            return;
        }

        state.records = state.records.slice(-this.config.maxSamples);
    }

    private cleanupStaleWallets(nowMs: number): void {
        if (this.behaviorByWallet.size < 5000) {
            return;
        }

        const staleCutoff = nowMs - this.windowMs * 2;
        for (const [walletAddress, state] of this.behaviorByWallet.entries()) {
            if (state.lastUpdatedMs < staleCutoff) {
                this.behaviorByWallet.delete(walletAddress);
            }
        }
    }

    private calculateBotScore(records: HumanFilterActivityRecord[]): number {
        const sampleCount = records.length;
        if (sampleCount === 0) {
            return 0;
        }

        const ordered = [...records].sort((left, right) => left.timestampMs - right.timestampMs);
        const amountUsdTotal = ordered.reduce((sum, record) => sum + record.amountUsd, 0);
        const averageAmountUsd = amountUsdTotal / sampleCount;

        const smallTradeCount = ordered.filter(record => record.amountUsd < this.config.smallTradeUsd).length;
        const smallTradeRatio = smallTradeCount / sampleCount;

        const buyCount = ordered.filter(record => record.type === 'BUY').length;
        const sellCount = ordered.filter(record => record.type === 'SELL').length;

        const uniqueTokens = new Set(
            ordered
                .map(record => record.tokenMint)
                .filter((mint): mint is string => Boolean(mint))
        ).size;

        const firstTimestamp = ordered[0].timestampMs;
        const lastTimestamp = ordered[ordered.length - 1].timestampMs;
        const durationMinutes = Math.max((lastTimestamp - firstTimestamp) / 60000, 1);
        const txPerMinute = sampleCount / durationMinutes;

        const intervalsMinutes: number[] = [];
        for (let index = 1; index < ordered.length; index++) {
            const interval = (ordered[index].timestampMs - ordered[index - 1].timestampMs) / 60000;
            if (interval > 0) {
                intervalsMinutes.push(interval);
            }
        }

        const frequencyComponent = this.clamp((txPerMinute / 1.2) * 35, 0, 35);
        const smallTradeComponent = smallTradeRatio * 18;

        const concentrationComponent = (
            uniqueTokens <= 2 && sampleCount >= 12
                ? 14
                : uniqueTokens <= 3 && sampleCount >= 18
                    ? 8
                    : 0
        );

        let regularityComponent = 0;
        if (intervalsMinutes.length >= 4) {
            const cv = this.coefficientOfVariation(intervalsMinutes);
            if (cv < 0.35) {
                regularityComponent = 20;
            } else if (cv < 0.6) {
                regularityComponent = 10;
            }
        }

        const buySellBalance = buyCount > 0 && sellCount > 0
            ? Math.min(buyCount, sellCount) / Math.max(buyCount, sellCount)
            : 0;

        const churnComponent = buySellBalance >= 0.8 && sampleCount >= 16 ? 10 : 0;

        const averageSizePenalty = averageAmountUsd >= 60_000
            ? -18
            : averageAmountUsd >= 30_000
                ? -8
                : 0;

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

    private extractTradeTokenMint(tx: ParsedTransactionDTO): string | undefined {
        if (tx.type === 'BUY' && tx.toToken && !this.isSolToken(tx.toToken)) {
            return tx.toToken.mint;
        }

        if (tx.type === 'SELL' && tx.fromToken && !this.isSolToken(tx.fromToken)) {
            return tx.fromToken.mint;
        }

        if (tx.tokenMint && tx.tokenMint !== SOL_MINT) {
            return tx.tokenMint;
        }

        return undefined;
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
