/**
 * Helius Blockchain Service
 * Implements IBlockchainService interface for Solana via Helius
 */

import Bottleneck from 'bottleneck';
import { Connection, PublicKey, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { IBlockchainService } from '../../domain/ports';
import { WalletPortfolioDTO } from '../../shared/types';
import { HeliusApiError } from '../../shared/errors';
import logger from '../../shared/utils/logger';
import { retryWithBackoff } from '../../shared/utils';

// Default SOL price — updated externally by WebhookProcessor
const DEFAULT_SOL_PRICE = 200;

export interface HeliusServiceConfig {
    apiKey: string;
    rpcUrl?: string;
    rateLimit?: {
        minTime: number;
        maxConcurrent: number;
    };
}

export class HeliusService implements IBlockchainService {
    private rpcUrl: string;
    private connection: Connection;
    private limiter: Bottleneck;
    private solPrice: number = DEFAULT_SOL_PRICE;

    // Balance cache: address → { balanceSol, fetchedAt }
    private balanceCache: Map<string, { balanceSol: number; fetchedAt: number }> = new Map();
    private readonly BALANCE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
    private readonly MAX_BALANCE_CACHE_SIZE = 500;

    constructor(config: HeliusServiceConfig) {
        this.rpcUrl =
            config.rpcUrl || `https://mainnet.helius-rpc.com/?api-key=${config.apiKey}`;

        this.connection = new Connection(this.rpcUrl, 'confirmed');

        this.limiter = new Bottleneck({
            minTime: config.rateLimit?.minTime ?? 100,
            maxConcurrent: config.rateLimit?.maxConcurrent ?? 5,
        });

        logger.info('✅ Helius blockchain service initialized (lazy RPC — no background polling)');
    }

    async getWalletBalance(address: string): Promise<number> {
        // Check cache first to avoid an RPC credit
        const cached = this.balanceCache.get(address);
        if (cached && Date.now() - cached.fetchedAt < this.BALANCE_CACHE_TTL_MS) {
            return cached.balanceSol;
        }

        try {
            const publicKey = new PublicKey(address);
            const balance = await retryWithBackoff(
                () => this.limiter.schedule(() => this.connection.getBalance(publicKey)),
                3,
                1000
            );
            const balanceSol = balance / LAMPORTS_PER_SOL;

            // Store in cache
            this.balanceCache.set(address, { balanceSol, fetchedAt: Date.now() });
            this.evictBalanceCacheIfNeeded();

            return balanceSol;
        } catch (error) {
            logger.error(`Failed to get wallet balance for ${address}:`, error);
            throw new HeliusApiError(`Failed to get wallet balance: ${error}`);
        }
    }

    async getWalletPortfolio(address: string): Promise<WalletPortfolioDTO> {
        try {
            const solBalance = await this.getWalletBalance(address);
            const totalUsdValue = solBalance * this.solPrice;

            return {
                address,
                solBalance,
                totalUsdValue,
            };
        } catch (error) {
            logger.error(`Failed to get wallet portfolio for ${address}:`, error);
            throw new HeliusApiError(`Failed to get wallet portfolio: ${error}`);
        }
    }

    /**
     * Update SOL price (called by WebhookProcessor's single price fetcher)
     */
    updateSolPrice(price: number): void {
        this.solPrice = price;
        logger.debug(`Updated SOL price to $${price}`);
    }

    /**
     * Evict oldest entries if balance cache exceeds max size
     */
    private evictBalanceCacheIfNeeded(): void {
        if (this.balanceCache.size <= this.MAX_BALANCE_CACHE_SIZE) return;

        const entries = Array.from(this.balanceCache.entries())
            .sort((a, b) => a[1].fetchedAt - b[1].fetchedAt);
        const toRemove = entries.slice(0, entries.length - this.MAX_BALANCE_CACHE_SIZE);
        for (const [key] of toRemove) {
            this.balanceCache.delete(key);
        }
    }

    /**
     * Stop operations (for cleanup). No-op now that background polling is removed.
     */
    stopSolPriceUpdates(): void {
        // No-op — HeliusService no longer runs its own price polling.
        // SOL price is fed by WebhookProcessor via updateSolPrice().
    }
}
