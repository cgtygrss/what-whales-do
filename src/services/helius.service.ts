import Bottleneck from 'bottleneck';
import { Connection, PublicKey } from '@solana/web3.js';
import { getConfig } from '../config';
import logger from '../utils/logger';
import {
    ParsedTransaction,
    TransactionType,
    HeliusTransaction,
    HeliusSwapEvent
} from '../types';

interface SignatureResult {
    signature: string;
    blockTime?: number;
}

// SOL price cache (could be enhanced with price API)
let solPriceUsd = 200; // Default fallback, will be updated

// Jupiter Aggregator v6 Program ID
const JUPITER_PROGRAM_ID = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';

/**
 * Service for interacting with Helius API using REST endpoints and WebSockets
 */
export class HeliusService {
    private apiKey: string;
    private rpcUrl: string;
    private connection: Connection;
    private limiter: Bottleneck;
    private lastProcessedSignature: string | null = null;
    private isMonitoring: boolean = false;
    private subscriptionId: number | null = null;

    constructor() {
        const config = getConfig();
        this.apiKey = config.heliusApiKey;
        this.rpcUrl = `https://mainnet.helius-rpc.com/?api-key=${this.apiKey}`;

        // Initialize Solana Connection
        this.connection = new Connection(this.rpcUrl, 'confirmed');

        // Rate limiter: 10 requests per second for free tier
        this.limiter = new Bottleneck({
            minTime: 100, // 100ms between requests = 10 req/s
            maxConcurrent: 5,
        });

        logger.info('✅ Helius service initialized');
    }

    /**
     * Make an RPC call to Helius
     */
    private async rpcCall<T>(method: string, params: unknown[]): Promise<T> {
        const response = await fetch(this.rpcUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method,
                params,
            }),
        });

        if (!response.ok) {
            throw new Error(`RPC call failed: ${response.statusText}`);
        }

        const data = await response.json() as { result?: T; error?: { message: string } };

        if (data.error) {
            throw new Error(`RPC error: ${data.error.message}`);
        }

        return data.result as T;
    }

    /**
     * Parse transactions using Helius enhanced API
     */
    private async parseTransactions(signatures: string[]): Promise<HeliusTransaction[]> {
        const url = `https://api.helius.xyz/v0/transactions?api-key=${this.apiKey}`;

        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ transactions: signatures }),
        });

        if (!response.ok) {
            throw new Error(`Parse transactions failed: ${response.statusText}`);
        }

        return response.json() as Promise<HeliusTransaction[]>;
    }

    /**
     * Update SOL price (simplified - could integrate with price API)
     */
    async updateSolPrice(): Promise<void> {
        try {
            // In production, fetch from Jupiter, Birdeye, or CoinGecko
            // For now, we use a reasonable estimate
            logger.debug(`Using SOL price: $${solPriceUsd}`);
        } catch (_error) {
            logger.warn('Failed to update SOL price, using cached value');
        }
    }

    /**
     * Start monitoring transactions for Jupiter Aggregator using WebSocket
     */
    async monitorTransactions(callback: (transactions: ParsedTransaction[]) => Promise<void>): Promise<void> {
        if (this.isMonitoring) {
            logger.warn('Already monitoring transactions');
            return;
        }

        this.isMonitoring = true;
        const jupiterPublicKey = new PublicKey(JUPITER_PROGRAM_ID);

        logger.info(`Started monitoring transactions for Jupiter Program: ${JUPITER_PROGRAM_ID}`);

        // Buffer for batch processing
        let signatureBuffer: Set<string> = new Set();
        const BATCH_INTERVAL_MS = 2000; // Process every 2 seconds

        // Set up the batch processor interval
        const intervalId = setInterval(async () => {
            if (signatureBuffer.size === 0) return;

            const signatures = Array.from(signatureBuffer);
            signatureBuffer.clear(); // Clear buffer immediately

            try {
                logger.debug(`Processing batch of ${signatures.length} signatures...`);

                // Fetch enhanced transaction details
                const enhancedTxs = await this.getEnhancedTransactions(signatures);

                // Parse and filter
                const parsed = enhancedTxs
                    .map((tx: HeliusTransaction) => this.parseTransaction(tx))
                    .filter((tx: ParsedTransaction | null): tx is ParsedTransaction => tx !== null);

                if (parsed.length > 0) {
                    await callback(parsed);
                }
            } catch (error) {
                logger.error('Error processing transaction batch:', error);
            }
        }, BATCH_INTERVAL_MS);

        // Subscribe to logs
        try {
            this.subscriptionId = this.connection.onLogs(
                jupiterPublicKey,
                (logs) => {
                    if (logs.err) return; // Skip failed transactions
                    signatureBuffer.add(logs.signature);
                },
                'confirmed'
            );
        } catch (error) {
            logger.error('Failed to subscribe to logs:', error);
            this.isMonitoring = false;
            clearInterval(intervalId);
            throw error;
        }
    }

    /**
     * Stop monitoring transactions
     */
    async stopMonitoring(): Promise<void> {
        if (this.subscriptionId !== null) {
            await this.connection.removeOnLogsListener(this.subscriptionId);
            this.subscriptionId = null;
        }
        this.isMonitoring = false;
        logger.info('Stopped monitoring transactions');
    }

    /**
     * Get enhanced transaction data from signatures
     */
    private async getEnhancedTransactions(signatures: string[]): Promise<HeliusTransaction[]> {
        try {
            // Batch signatures to avoid rate limits
            const batchSize = 20;
            const results: HeliusTransaction[] = [];

            for (let i = 0; i < signatures.length; i += batchSize) {
                const batch = signatures.slice(i, i + batchSize);

                const enhanced = await this.limiter.schedule(async () => {
                    try {
                        const parsed = await this.parseTransactions(batch);
                        return parsed;
                    } catch (error) {
                        logger.warn(`Failed to parse batch ${i / batchSize + 1}:`, error);
                        return [];
                    }
                });

                results.push(...enhanced);
            }

            return results;
        } catch (error) {
            logger.error('Error getting enhanced transactions:', error);
            return [];
        }
    }

    /**
     * Parse a Helius transaction into our format
     */
    private parseTransaction(tx: HeliusTransaction): ParsedTransaction | null {
        try {
            // Extract swap details first to help with classification
            const swapDetails = this.extractSwapDetails(tx);
            if (!swapDetails) return null;

            // Filter for swap/buy/sell transactions
            const type = this.determineTransactionType(tx, swapDetails);
            if (!type) return null;

            const parsed: ParsedTransaction = {
                signature: tx.signature,
                type,
                timestamp: new Date(tx.timestamp * 1000),
                slot: tx.slot,
                walletAddress: tx.feePayer,
                tokenMint: swapDetails.tokenMint,
                tokenSymbol: swapDetails.tokenSymbol,
                amountSol: swapDetails.amountSol,
                amountUsd: swapDetails.amountSol * solPriceUsd,
                fromToken: swapDetails.fromToken,
                toToken: swapDetails.toToken,
                raw: tx,
            };

            return parsed;
        } catch (_error) {
            logger.debug(`Failed to parse transaction ${tx.signature}`);
            return null;
        }
    }

    /**
     * Determine transaction type from Helius data and extracted details
     */
    private determineTransactionType(tx: HeliusTransaction, swapDetails?: any): TransactionType | null {
        const txType = tx.type?.toUpperCase();

        // If we have swap details, use them for more accurate classification
        if (swapDetails) {
            const { fromToken, toToken } = swapDetails;
            const stablecoins = new Set([
                'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
                'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
            ]);

            // Check if it's a stablecoin swap
            if (toToken && stablecoins.has(toToken.mint)) {
                // Buying Stablecoin = Selling something else (e.g. SOL -> USDC)
                // If input is SOL or undefined (native SOL), it's a SELL
                if (!fromToken || !stablecoins.has(fromToken.mint)) {
                    return 'SELL';
                }
            }

            if (fromToken && stablecoins.has(fromToken.mint)) {
                // Selling Stablecoin = Buying something else (e.g. USDC -> SOL)
                // If output is SOL or undefined (native SOL), it's a BUY
                if (!toToken || !stablecoins.has(toToken.mint)) {
                    return 'BUY';
                }
            }
        }

        if (txType === 'SWAP') return 'SWAP';
        if (txType === 'BUY') return 'BUY';
        if (txType === 'SELL') return 'SELL';

        // Check for swap events
        if (tx.events?.swap) return 'SWAP';

        // Infer from transfers
        if (tx.nativeTransfers && tx.tokenTransfers?.length) {
            const nativeOut = tx.nativeTransfers.some(t => t.fromUserAccount === tx.feePayer);
            const tokenIn = tx.tokenTransfers.some(t => t.toUserAccount === tx.feePayer);

            if (nativeOut && tokenIn) return 'BUY';

            const tokenOut = tx.tokenTransfers.some(t => t.fromUserAccount === tx.feePayer);
            const nativeIn = tx.nativeTransfers.some(t => t.toUserAccount === tx.feePayer);

            if (tokenOut && nativeIn) return 'SELL';

            if (tx.tokenTransfers.length >= 2) return 'SWAP';
        }

        return null;
    }

    /**
     * Extract swap/trade details from transaction
     */
    private extractSwapDetails(tx: HeliusTransaction): {
        amountSol: number;
        tokenMint?: string;
        tokenSymbol?: string;
        fromToken?: { mint: string; symbol?: string; amount: number; decimals: number };
        toToken?: { mint: string; symbol?: string; amount: number; decimals: number };
    } | null {
        try {
            // Check for swap event
            if (tx.events?.swap) {
                return this.extractFromSwapEvent(tx.events.swap);
            }

            // Calculate from transfers
            let amountSol = 0;
            let tokenMint: string | undefined;

            // Sum native transfers
            for (const transfer of tx.nativeTransfers || []) {
                if (transfer.fromUserAccount === tx.feePayer) {
                    amountSol += transfer.amount / 1e9;
                }
                if (transfer.toUserAccount === tx.feePayer) {
                    amountSol += transfer.amount / 1e9;
                }
            }

            // Get primary token involved
            for (const transfer of tx.tokenTransfers || []) {
                if (transfer.toUserAccount === tx.feePayer ||
                    transfer.fromUserAccount === tx.feePayer) {
                    tokenMint = transfer.mint;
                    break;
                }
            }

            if (amountSol === 0 && !tokenMint) return null;

            return {
                amountSol: Math.abs(amountSol),
                tokenMint,
            };
        } catch (_error) {
            logger.debug('Error extracting swap details');
            return null;
        }
    }

    /**
     * Extract details from Helius swap event
     */
    private extractFromSwapEvent(swap: HeliusSwapEvent): {
        amountSol: number;
        tokenMint?: string;
        tokenSymbol?: string;
        fromToken?: { mint: string; symbol?: string; amount: number; decimals: number };
        toToken?: { mint: string; symbol?: string; amount: number; decimals: number };
    } | null {
        let amountSol = 0;
        let tokenMint: string | undefined;
        let fromToken: { mint: string; symbol?: string; amount: number; decimals: number } | undefined;
        let toToken: { mint: string; symbol?: string; amount: number; decimals: number } | undefined;

        // Recursive helper to get all SOL movement from inner swaps
        const processSwap = (s: HeliusSwapEvent) => {
            if (s.nativeInput) {
                amountSol += parseFloat(s.nativeInput.amount) / 1e9;
            }
            if (s.nativeOutput) {
                amountSol += parseFloat(s.nativeOutput.amount) / 1e9;
            }
            if (s.innerSwaps && s.innerSwaps.length > 0) {
                s.innerSwaps.forEach(inner => processSwap(inner));
            }
        };

        // Process top-level and inner swaps for SOL volume
        processSwap(swap);

        // Token inputs
        if (swap.tokenInputs?.length) {
            const input = swap.tokenInputs[0];
            tokenMint = input.mint;
            fromToken = {
                mint: input.mint,
                amount: parseFloat(input.rawTokenAmount.tokenAmount) / Math.pow(10, input.rawTokenAmount.decimals),
                decimals: input.rawTokenAmount.decimals,
            };
        }

        // Token outputs
        if (swap.tokenOutputs?.length) {
            const output = swap.tokenOutputs[0];
            if (!tokenMint) tokenMint = output.mint;
            toToken = {
                mint: output.mint,
                amount: parseFloat(output.rawTokenAmount.tokenAmount) / Math.pow(10, output.rawTokenAmount.decimals),
                decimals: output.rawTokenAmount.decimals,
            };
        }

        // If no native SOL moved (Token-to-Token swap), try to estimate value from stablecoins
        if (amountSol === 0 && (fromToken || toToken)) {
            const stablecoins = new Set([
                'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
                'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
            ]);

            if (fromToken && stablecoins.has(fromToken.mint)) {
                // Input was stablecoin, value is amount
                // Convert back to estimated SOL amount using current price
                amountSol = fromToken.amount / solPriceUsd;
            } else if (toToken && stablecoins.has(toToken.mint)) {
                // Output was stablecoin
                amountSol = toToken.amount / solPriceUsd;
            }
        }

        if (amountSol === 0 && !fromToken && !toToken) return null;

        return {
            amountSol: Math.abs(amountSol),
            tokenMint,
            fromToken,
            toToken,
        };
    }

    /**
     * Get transactions for a specific wallet
     */
    async getWalletTransactions(
        address: string,
        limit: number = 50
    ): Promise<ParsedTransaction[]> {
        return this.limiter.schedule(async () => {
            try {
                logger.debug(`Fetching transactions for wallet ${address}...`);

                const signatures = await this.rpcCall<SignatureResult[]>(
                    'getSignaturesForAddress',
                    [address, { limit }]
                );

                if (!signatures || signatures.length === 0) {
                    return [];
                }

                const sigs = signatures.map((s: SignatureResult) => s.signature);
                const enhanced = await this.getEnhancedTransactions(sigs);

                return enhanced
                    .map((tx: HeliusTransaction) => this.parseTransaction(tx))
                    .filter((tx: ParsedTransaction | null): tx is ParsedTransaction => tx !== null);
            } catch (error) {
                logger.error(`Error fetching wallet transactions for ${address}:`, error);
                return [];
            }
        });
    }

    /**
     * Get wallet portfolio (SOL balance and total assets value)
     */
    async getWalletPortfolio(address: string): Promise<{ solBalance: number; totalUsdValue: number }> {
        return this.limiter.schedule(async () => {
            try {
                // 1. Get SOL balance via standard RPC
                const accountInfo = await this.rpcCall<any>('getAccountInfo', [address, { encoding: 'jsonParsed' }]);
                const lamports = accountInfo?.value?.lamports || 0;
                const solBalance = lamports / 1e9;

                // 2. Get all assets via Helius DAS API to calculate USD value
                // Note: DAS API requires a different endpoint structure or specific method
                // We'll use the searchAssets or getAssetsByOwner via the search API
                const url = `https://mainnet.helius-rpc.com/?api-key=${this.apiKey}`;

                const assetResponse = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        jsonrpc: '2.0',
                        id: 'my-id',
                        method: 'getAssetsByOwner',
                        params: {
                            ownerAddress: address,
                            page: 1,
                            limit: 1000,
                            displayOptions: {
                                showFungible: true,
                                showNative: true,
                            }
                        },
                    }),
                });

                const assetData = await assetResponse.json() as any;
                let totalUsdValue = solBalance * solPriceUsd;

                if (assetData.result?.items) {
                    for (const item of assetData.result.items) {
                        // Check if it's a fungible token with price info
                        if (item.token_info?.price_info?.total_price) {
                            totalUsdValue += item.token_info.price_info.total_price;
                        }
                    }
                }

                logger.debug(`Wallet ${address} portfolio: ${solBalance.toFixed(2)} SOL ($${totalUsdValue.toFixed(2)})`);

                return {
                    solBalance,
                    totalUsdValue
                };
            } catch (error) {
                logger.error(`Error getting wallet portfolio for ${address}:`, error);
                return { solBalance: 0, totalUsdValue: 0 };
            }
        });
    }

    /**
     * Set last processed signature for pagination
     */
    setLastProcessedSignature(signature: string): void {
        this.lastProcessedSignature = signature;
    }

    /**
     * Get last processed signature
     */
    getLastProcessedSignature(): string | null {
        return this.lastProcessedSignature;
    }

    /**
     * Update SOL price (can be enhanced with price feeds)
     */
    setSolPrice(price: number): void {
        solPriceUsd = price;
        logger.info(`SOL price updated to $${price}`);
    }
}

export const heliusService = new HeliusService();
export default heliusService;
