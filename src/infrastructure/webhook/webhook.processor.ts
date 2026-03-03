/**
 * Webhook Processor
 * Processes incoming Helius webhook payloads and converts them to ParsedTransactionDTO
 * Includes production-grade filtering to reduce credit consumption
 */

import { LAMPORTS_PER_SOL } from '@solana/web3.js';
import { HeliusWebhookPayload } from './webhook.types';
import { ParsedTransactionDTO, TransactionType, TokenInfo } from '../../shared/types';
import logger from '../../shared/utils/logger';

// Default SOL price - should be updated from price API
const DEFAULT_SOL_PRICE = 200;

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
    solPrice?: number;
}

/** Tracks filtering efficiency metrics */
interface FilterMetrics {
    totalReceived: number;
    droppedNonSwap: number;
    droppedFailed: number;
    droppedBelowThreshold: number;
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
        processed: 0,
        lastLogTime: Date.now(),
    };

    constructor(config: WebhookProcessorConfig) {
        this.config = config;
        this.solPrice = config.solPrice || DEFAULT_SOL_PRICE;
        logger.info(`📊 WebhookProcessor initialized — min process threshold: ${config.minProcessSol} SOL (~$${config.minProcessSol * this.solPrice})`);
    }

    /**
     * Update SOL price
     */
    updateSolPrice(price: number): void {
        this.solPrice = price;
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

        // Check for native SOL input/output
        if (swap.nativeInput) {
            const solAmount = parseInt(swap.nativeInput.amount) / LAMPORTS_PER_SOL;
            amountSol = solAmount;
            transactionType = 'SELL'; // Spending SOL = buying token

            fromToken = {
                mint: 'So11111111111111111111111111111111111111112',
                symbol: 'SOL',
                name: 'Solana',
                amount: solAmount,
                decimals: 9,
            };
        }

        if (swap.nativeOutput) {
            const solAmount = parseInt(swap.nativeOutput.amount) / LAMPORTS_PER_SOL;
            amountSol = Math.max(amountSol, solAmount);
            transactionType = 'BUY'; // Receiving SOL = selling token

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

        // Process token inputs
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

            // If no SOL amount yet, this might be a token-to-token swap
            if (!swap.nativeOutput) {
                primaryTokenMint = input.mint;
                primaryTokenSymbol = metadata?.symbol;
                primaryTokenName = metadata?.name;
                primaryTokenAmount = amount;
            }
        }

        // Process token outputs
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

            // If buying a token (SOL -> Token), track the token
            if (swap.nativeInput) {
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
        } else if (amountUsd >= 5000) { // High value but not whale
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

        const { totalReceived, droppedNonSwap, droppedFailed, droppedBelowThreshold, processed } = this.metrics;
        const totalDropped = droppedNonSwap + droppedFailed + droppedBelowThreshold;
        const filterRate = totalReceived > 0 ? ((totalDropped / totalReceived) * 100).toFixed(1) : '0';

        logger.info(`📊 Webhook Filter Metrics (last ${Math.round(METRICS_LOG_INTERVAL_MS / 60000)}min):`);
        logger.info(`   Total received: ${totalReceived}`);
        logger.info(`   Dropped (non-swap): ${droppedNonSwap}`);
        logger.info(`   Dropped (failed tx): ${droppedFailed}`);
        logger.info(`   Dropped (below ${this.config.minProcessSol} SOL): ${droppedBelowThreshold}`);
        logger.info(`   Processed: ${processed}`);
        logger.info(`   Filter rate: ${filterRate}% filtered out`);

        // Reset counters
        this.metrics = {
            totalReceived: 0,
            droppedNonSwap: 0,
            droppedFailed: 0,
            droppedBelowThreshold: 0,
            processed: 0,
            lastLogTime: now,
        };
    }
}
