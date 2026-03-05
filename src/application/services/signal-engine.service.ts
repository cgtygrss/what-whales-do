/**
 * Signal Engine Service
 *
 * Generates directional trading signals from real-time webhook
 * transaction flow. Maintains a sliding window of recent BUY/SELL
 * transactions and emits signals when flow imbalance is detected.
 *
 * Extracted from the old ApplicationService God class.
 */

import { ITelegramService } from '../../domain/ports';
import { ParsedTransactionDTO, SignalDirection, TradingSignalDTO } from '../../shared/types';
import logger from '../../shared/utils/logger';

export class SignalEngineService {
    private signalBuffer: ParsedTransactionDTO[] = [];
    private lastSignalAt = 0;
    private lastSignalDirection: SignalDirection | null = null;

    private readonly SIGNAL_WINDOW_MS = 24 * 60 * 60 * 1000;
    private readonly SIGNAL_MIN_SAMPLE_SIZE = 10;
    private readonly SIGNAL_MIN_DIRECTIONAL_VOLUME_USD = 300_000;
    private readonly SIGNAL_MIN_CONFIDENCE = 62;
    private readonly SIGNAL_REVERSAL_CONFIDENCE = 78;
    private readonly SIGNAL_COOLDOWN_MS = 8 * 60 * 1000;
    private readonly SIGNAL_WHALE_USD = 1_000_000;

    constructor(private readonly telegramService: ITelegramService) {}

    async processTransactions(transactions: ParsedTransactionDTO[]): Promise<void> {
        const signal = this.buildDirectionalSignal(transactions);
        if (!signal) return;

        const result = await this.telegramService.sendTradingSignal(signal);
        if (result.success) {
            logger.info(`📡 ${signal.direction} signal published (confidence=${signal.confidenceScore}, samples=${signal.sampleSize})`);
        } else {
            logger.warn(`Failed to publish ${signal.direction} signal:`, result.error);
        }
    }

    private buildDirectionalSignal(transactions: ParsedTransactionDTO[]): TradingSignalDTO | null {
        const now = Date.now();

        for (const tx of transactions) {
            if (tx.type === 'BUY' || tx.type === 'SELL') {
                this.signalBuffer.push(tx);
            }
        }

        this.signalBuffer = this.signalBuffer.filter((tx) => now - tx.timestamp.getTime() <= this.SIGNAL_WINDOW_MS);

        if (this.signalBuffer.length < this.SIGNAL_MIN_SAMPLE_SIZE) return null;

        let buyFlowUsd = 0, sellFlowUsd = 0, buyCount = 0, sellCount = 0, whaleCount = 0;

        for (const tx of this.signalBuffer) {
            const w = this.getDirectionalWeight(tx);
            if (tx.type === 'BUY') { buyFlowUsd += tx.amountUsd * w; buyCount++; }
            else { sellFlowUsd += tx.amountUsd * w; sellCount++; }
            if (tx.amountUsd >= this.SIGNAL_WHALE_USD) whaleCount++;
        }

        const totalFlow = buyFlowUsd + sellFlowUsd;
        if (totalFlow < this.SIGNAL_MIN_DIRECTIONAL_VOLUME_USD) return null;

        const netFlowUsd = buyFlowUsd - sellFlowUsd;
        const direction: SignalDirection = netFlowUsd > 0 ? 'BUY' : 'SELL';
        const flowStrength = Math.abs(netFlowUsd) / totalFlow;

        // Recent momentum
        const recent = this.signalBuffer.slice(-Math.min(10, this.signalBuffer.length));
        let recentBuyUsd = 0, recentSellUsd = 0;
        for (const tx of recent) {
            tx.type === 'BUY' ? (recentBuyUsd += tx.amountUsd) : (recentSellUsd += tx.amountUsd);
        }
        const recentTotal = recentBuyUsd + recentSellUsd;
        const recentBias = recentTotal > 0 ? Math.abs(recentBuyUsd - recentSellUsd) / recentTotal : 0;

        const countTotal = buyCount + sellCount;
        const countBias = countTotal > 0 ? Math.abs(buyCount - sellCount) / countTotal : 0;
        const whaleSupport = Math.min(1, whaleCount / 3);

        let confidence = Math.round(flowStrength * 60 + recentBias * 20 + countBias * 10 + whaleSupport * 10);
        confidence = Math.max(0, Math.min(100, confidence));

        if (confidence < this.SIGNAL_MIN_CONFIDENCE) return null;

        const inCooldown = now - this.lastSignalAt < this.SIGNAL_COOLDOWN_MS;
        const dirChanged = this.lastSignalDirection !== direction;
        if (inCooldown && !dirChanged) return null;
        if (inCooldown && dirChanged && confidence < this.SIGNAL_REVERSAL_CONFIDENCE) return null;

        this.lastSignalAt = now;
        this.lastSignalDirection = direction;

        const reasons = [
            `${buyCount} buy vs ${sellCount} sell in last ${Math.round(this.SIGNAL_WINDOW_MS / 60_000)}m`,
            `Weighted: ${Math.round(buyFlowUsd).toLocaleString('en-US')} buy vs ${Math.round(sellFlowUsd).toLocaleString('en-US')} sell`,
            `${direction === 'BUY' ? 'Upside' : 'Downside'} pressure ${Math.round(flowStrength * 100)}%`,
        ];
        if (whaleCount > 0) reasons.push(`${whaleCount} whale tx(s) in trend`);
        if (recent.length > 0) reasons.push(`Recent momentum bias ${Math.round(recentBias * 100)}%`);

        return {
            direction, confidenceScore: confidence,
            buyFlowUsd, sellFlowUsd, netFlowUsd,
            sampleSize: this.signalBuffer.length,
            windowMinutes: Math.round(this.SIGNAL_WINDOW_MS / 60_000),
            reasons, generatedAt: new Date(now),
        };
    }

    private getDirectionalWeight(tx: ParsedTransactionDTO): number {
        let w = 1;
        if (tx.amountUsd >= this.SIGNAL_WHALE_USD) w += 0.5;
        else if (tx.amountUsd >= 250_000) w += 0.25;
        if (tx.alertMetadata?.confidenceScore) w += Math.min(0.2, tx.alertMetadata.confidenceScore / 500);
        return w;
    }
}
