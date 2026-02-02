/**
 * Webhook Processor
 * Processes incoming Helius webhook payloads and converts them to ParsedTransactionDTO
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
    solPrice?: number;
}

export class WebhookProcessor {
    private config: WebhookProcessorConfig;
    private solPrice: number;

    constructor(config: WebhookProcessorConfig) {
        this.config = config;
        this.solPrice = config.solPrice || DEFAULT_SOL_PRICE;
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

        for (const payload of payloads) {
            try {
                const parsed = this.parseWebhookPayload(payload);
                if (parsed) {
                    transactions.push(parsed);
                }
            } catch (error) {
                logger.error(`Error parsing webhook payload ${payload.signature}:`, error);
            }
        }

        return transactions;
    }

    /**
     * Parse a single webhook payload into ParsedTransactionDTO
     */
    private parseWebhookPayload(payload: HeliusWebhookPayload): ParsedTransactionDTO | null {
        // Only process SWAP transactions
        if (payload.type !== 'SWAP') {
            logger.debug(`Skipping non-swap transaction: ${payload.type}`);
            return null;
        }

        const swap = payload.events?.swap;
        if (!swap) {
            logger.debug(`No swap event found in transaction: ${payload.signature}`);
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

        // Skip if below minimum threshold for DB save
        if (amountSol < 1) {
            logger.debug(`Skipping small transaction: ${amountSol} SOL`);
            return null;
        }

        // Determine alert type
        let alertType: 'WHALE' | 'HIGH_VALUE' | undefined;
        if (amountSol >= this.config.whaleThresholdSol || amountUsd >= this.config.whaleThresholdUsd) {
            alertType = 'WHALE';
        } else if (amountUsd >= 50000) { // High value but not whale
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
}
