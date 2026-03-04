/**
 * Webhook Processor
 * Processes incoming Helius webhook payloads and converts them to ParsedTransactionDTO
 * Includes production-grade filtering to reduce credit consumption
 */

import { LAMPORTS_PER_SOL } from '@solana/web3.js';
import { HeliusWebhookPayload } from './webhook.types';
import { ParsedTransactionDTO, TransactionType, TokenInfo } from '../../shared/types';
import logger from '../../shared/utils/logger';
import { retryWithBackoff } from '../../shared/utils';

// Default SOL price — updated periodically via CoinGecko
const DEFAULT_SOL_PRICE = 200;
const SOL_PRICE_UPDATE_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

// Known token metadata cache
const TOKEN_METADATA: Record<string, { symbol: string; name: string; decimals: number }> = {
    'So11111111111111111111111111111111111111112': { symbol: 'SOL', name: 'Wrapped SOL', decimals: 9 },
    'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': { symbol: 'USDC', name: 'USD Coin', decimals: 6 },
    'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB': { symbol: 'USDT', name: 'Tether USD', decimals: 6 },
};

export interface WebhookProcessorConfig {
    whaleThresholdSol: number;
    whaleThresholdUsd: number;
    minProcessSol: number;
    minProcessUsd?: number;
    highValueThresholdUsd?: number;
    solPrice?: number;
}

/** Tracks filtering efficiency metrics */
interface FilterMetrics {
    totalReceived: number;
    droppedNonSwap: number;
    droppedFailed: number;
    droppedBelowThreshold: number;
    droppedBelowUsd: number;
    processed: number;
    lastLogTime: number;
}

// Log metrics every 5 minutes
const METRICS_LOG_INTERVAL_MS = 5 * 60 * 1000;

export class WebhookProcessor {
    private config: WebhookProcessorConfig;
    private solPrice: number;
    private metrics: FilterMetrics = {
        totalReceived: 0,
        droppedNonSwap: 0,
        droppedFailed: 0,
        droppedBelowThreshold: 0,
        droppedBelowUsd: 0,
        processed: 0,
        lastLogTime: Date.now(),
    };

    private highValueThresholdUsd: number;
    private solPriceUpdateTimer: ReturnType<typeof setInterval> | null = null;

    /** Optional listeners that receive SOL price updates (e.g., HeliusService) */
    private priceListeners: Array<(price: number) => void> = [];

    constructor(config: WebhookProcessorConfig) {
        this.config = config;
        this.solPrice = config.solPrice || DEFAULT_SOL_PRICE;
        this.highValueThresholdUsd = config.highValueThresholdUsd ?? 5000;
        logger.info(
            `📊 WebhookProcessor initialized — min process: ${config.minProcessSol} SOL (~$${config.minProcessSol * this.solPrice}), min USD: $${config.minProcessUsd ?? 0}`
        );

        // Start periodic SOL price updates
        this.startSolPriceUpdates();
    }

    /**
     * Register a listener that gets notified when SOL price updates
     */
    onPriceUpdate(listener: (price: number) => void): void {
        this.priceListeners.push(listener);
        // Immediately send current price to new listener
        listener(this.solPrice);
    }

    /**
     * Update SOL price and notify all listeners
     */
    updateSolPrice(price: number): void {
        this.solPrice = price;
        for (const listener of this.priceListeners) {
            try {
                listener(price);
            } catch {
                // Non-critical — don't break price updates
            }
        }
    }

    /**
     * Fetch SOL price from CoinGecko and update
     */
    private async fetchSolPrice(): Promise<void> {
        try {
            const price = await retryWithBackoff(async () => {
                const res = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd');
                if (!res.ok) throw new Error(`CoinGecko API error: ${res.status}`);
                const data = await res.json() as { solana?: { usd?: number } };
                if (!data.solana?.usd) throw new Error('Invalid CoinGecko response');
                return data.solana.usd;
            }, 2, 10000);

            const oldPrice = this.solPrice;
            this.updateSolPrice(price);
            logger.info(`💰 SOL price updated: $${oldPrice} → $${price}`);
        } catch (error) {
            logger.warn('Failed to fetch SOL price, keeping current value:', error);
        }
    }

    /**
     * Start periodic SOL price updates
     */
    private startSolPriceUpdates(): void {
        // Fetch immediately on startup
        this.fetchSolPrice();

        // Then update periodically
        this.solPriceUpdateTimer = setInterval(() => {
            this.fetchSolPrice();
        }, SOL_PRICE_UPDATE_INTERVAL_MS);
    }

    /**
     * Stop periodic SOL price updates
     */
    stopSolPriceUpdates(): void {
        if (this.solPriceUpdateTimer) {
            clearInterval(this.solPriceUpdateTimer);
            this.solPriceUpdateTimer = null;
        }
    }

    /**
     * Get current SOL price
     */
    getSolPrice(): number {
        return this.solPrice;
    }

    /**
     * Process webhook payloads and filter for whale transactions
     */
    processWebhookPayloads(payloads: HeliusWebhookPayload[]): ParsedTransactionDTO[] {
        const transactions: ParsedTransactionDTO[] = [];

        this.metrics.totalReceived += payloads.length;

        for (const payload of payloads) {
            try {
                const parsed = this.parseWebhookPayload(payload);
                if (parsed) {
                    transactions.push(parsed);
                    this.metrics.processed++;
                }
            } catch (error) {
                logger.error(`Error parsing webhook payload ${payload.signature}:`, error);
            }
        }

        // Periodically log filter efficiency
        this.logMetricsIfDue();

        return transactions;
    }

    /**
     * Parse a single webhook payload into ParsedTransactionDTO
     */
    private parseWebhookPayload(payload: HeliusWebhookPayload): ParsedTransactionDTO | null {
        // EARLY EXIT 1: Skip non-SWAP transactions immediately
        if (payload.type !== 'SWAP') {
            this.metrics.droppedNonSwap++;
            return null;
        }

        // EARLY EXIT 2: Skip failed/reverted transactions
        if ((payload as any).transactionError) {
            this.metrics.droppedFailed++;
            return null;
        }

        const swap = payload.events?.swap;
        if (!swap) {
            this.metrics.droppedNonSwap++;
            return null;
        }

        // Extract transaction details
        const walletAddress = payload.feePayer;
        let amountSol = 0;
        let transactionType: TransactionType = 'SWAP';
        let fromToken: TokenInfo | undefined;
        let toToken: TokenInfo | undefined;
        let primaryTokenMint: string | undefined;
        let primaryTokenSymbol: string | undefined;
        let primaryTokenName: string | undefined;
        let primaryTokenAmount: number | undefined;

        const hasNativeInput = !!swap.nativeInput;
        const hasNativeOutput = !!swap.nativeOutput;

        // Determine transaction type from a TOKEN-centric perspective:
        //   - nativeInput only  → wallet spends SOL to acquire token  = BUY
        //   - nativeOutput only → wallet sells token to receive SOL   = SELL
        //   - both present      → multi-hop swap routed through SOL   = SWAP
        if (hasNativeInput && hasNativeOutput) {
            // Token-to-token swap routed through SOL (e.g. TokenA → SOL → TokenB)
            transactionType = 'SWAP';
            const inputSol = Number(swap.nativeInput!.amount) / LAMPORTS_PER_SOL;
            const outputSol = Number(swap.nativeOutput!.amount) / LAMPORTS_PER_SOL;
            amountSol = Math.max(inputSol, outputSol);
        } else if (hasNativeInput) {
            // SOL leaves wallet → buying tokens with SOL
            const solAmount = Number(swap.nativeInput!.amount) / LAMPORTS_PER_SOL;
            amountSol = solAmount;
            transactionType = 'SELL';

            fromToken = {
                mint: 'So11111111111111111111111111111111111111112',
                symbol: 'SOL',
                name: 'Solana',
                amount: solAmount,
                decimals: 9,
            };
        } else if (hasNativeOutput) {
            // SOL enters wallet → selling tokens for SOL
            const solAmount = Number(swap.nativeOutput!.amount) / LAMPORTS_PER_SOL;
            amountSol = solAmount;
            transactionType = 'BUY';

            toToken = {
                mint: 'So11111111111111111111111111111111111111112',
                symbol: 'SOL',
                name: 'Solana',
                amount: solAmount,
                decimals: 9,
            };
        }

        // EARLY EXIT 3: Drop transactions below the minimum SOL threshold
        // This is the main credit-saving filter — skip before expensive token lookups
        if (amountSol < this.config.minProcessSol) {
            this.metrics.droppedBelowThreshold++;
            return null;
        }

        // EARLY EXIT 4: Drop transactions below configured USD threshold
        // Keeps parsing aligned with alert/DB thresholds before token enrichment
        const estimatedUsd = amountSol * this.solPrice;
        if (this.config.minProcessUsd && estimatedUsd < this.config.minProcessUsd) {
            this.metrics.droppedBelowUsd++;
            return null;
        }

        // Process token inputs (tokens leaving wallet)
        if (swap.tokenInputs && swap.tokenInputs.length > 0) {
            const input = swap.tokenInputs[0];
            const amount = parseInt(input.rawTokenAmount.tokenAmount) / Math.pow(10, input.rawTokenAmount.decimals);
            const metadata = TOKEN_METADATA[input.mint];

            fromToken = fromToken || {
                mint: input.mint,
                symbol: metadata?.symbol,
                name: metadata?.name,
                amount: amount,
                decimals: input.rawTokenAmount.decimals,
            };

            // When selling tokens for SOL, the input token is the primary
            if (transactionType === 'SELL') {
                primaryTokenMint = input.mint;
                primaryTokenSymbol = metadata?.symbol;
                primaryTokenName = metadata?.name;
                primaryTokenAmount = amount;
            }

            // Token-to-token swap: also track the input token
            if (transactionType === 'SWAP') {
                primaryTokenMint = input.mint;
                primaryTokenSymbol = metadata?.symbol;
                primaryTokenName = metadata?.name;
                primaryTokenAmount = amount;
            }
        }

        // Process token outputs (tokens entering wallet)
        if (swap.tokenOutputs && swap.tokenOutputs.length > 0) {
            const output = swap.tokenOutputs[0];
            const amount = parseInt(output.rawTokenAmount.tokenAmount) / Math.pow(10, output.rawTokenAmount.decimals);
            const metadata = TOKEN_METADATA[output.mint];

            toToken = toToken || {
                mint: output.mint,
                symbol: metadata?.symbol,
                name: metadata?.name,
                amount: amount,
                decimals: output.rawTokenAmount.decimals,
            };

            // When buying tokens with SOL, the output token is the primary
            if (transactionType === 'BUY') {
                primaryTokenMint = output.mint;
                primaryTokenSymbol = metadata?.symbol;
                primaryTokenName = metadata?.name;
                primaryTokenAmount = amount;
            }
        }

        // Calculate USD value
        const amountUsd = amountSol * this.solPrice;

        // Determine alert type
        let alertType: 'WHALE' | 'HIGH_VALUE' | undefined;
        if (amountSol >= this.config.whaleThresholdSol || amountUsd >= this.config.whaleThresholdUsd) {
            alertType = 'WHALE';
        } else if (amountUsd >= this.highValueThresholdUsd) { // High value but not whale
            alertType = 'HIGH_VALUE';
        }

        const transaction: ParsedTransactionDTO = {
            signature: payload.signature,
            type: transactionType,
            timestamp: new Date(payload.timestamp * 1000),
            slot: payload.slot,
            walletAddress,
            tokenMint: primaryTokenMint,
            tokenSymbol: primaryTokenSymbol,
            tokenName: primaryTokenName,
            amountToken: primaryTokenAmount,
            amountSol,
            amountUsd,
            fromToken,
            toToken,
            alertType,
            raw: payload,
        };

        logger.debug(`Parsed transaction: ${payload.signature}`, {
            type: transactionType,
            amountSol,
            amountUsd,
            alertType,
        });

        return transaction;
    }

    /**
     * Filter transactions for whale-level only
     */
    filterWhaleTransactions(transactions: ParsedTransactionDTO[]): ParsedTransactionDTO[] {
        return transactions.filter(tx => tx.alertType === 'WHALE');
    }

    /**
     * Check if a transaction is a whale transaction
     */
    isWhaleTransaction(tx: ParsedTransactionDTO): boolean {
        return tx.amountSol >= this.config.whaleThresholdSol ||
            tx.amountUsd >= this.config.whaleThresholdUsd;
    }

    /**
     * Get current filter metrics
     */
    getMetrics(): FilterMetrics {
        return { ...this.metrics };
    }

    /**
     * Log metrics periodically to monitor filter efficiency
     */
    private logMetricsIfDue(): void {
        const now = Date.now();
        if (now - this.metrics.lastLogTime < METRICS_LOG_INTERVAL_MS) {
            return;
        }

        const {
            totalReceived,
            droppedNonSwap,
            droppedFailed,
            droppedBelowThreshold,
            droppedBelowUsd,
            processed,
        } = this.metrics;
        const totalDropped = droppedNonSwap + droppedFailed + droppedBelowThreshold + droppedBelowUsd;
        const filterRate = totalReceived > 0 ? ((totalDropped / totalReceived) * 100).toFixed(1) : '0';

        logger.info(`📊 Webhook Filter Metrics (last ${Math.round(METRICS_LOG_INTERVAL_MS / 60000)}min):`);
        logger.info(`   Total received: ${totalReceived}`);
        logger.info(`   Dropped (non-swap): ${droppedNonSwap}`);
        logger.info(`   Dropped (failed tx): ${droppedFailed}`);
        logger.info(`   Dropped (below ${this.config.minProcessSol} SOL): ${droppedBelowThreshold}`);
        logger.info(`   Dropped (below $${this.config.minProcessUsd ?? 0}): ${droppedBelowUsd}`);
        logger.info(`   Processed: ${processed}`);
        logger.info(`   Filter rate: ${filterRate}% filtered out`);

        // Reset counters
        this.metrics = {
            totalReceived: 0,
            droppedNonSwap: 0,
            droppedFailed: 0,
            droppedBelowThreshold: 0,
            droppedBelowUsd: 0,
            processed: 0,
            lastLogTime: now,
        };
    }
}
