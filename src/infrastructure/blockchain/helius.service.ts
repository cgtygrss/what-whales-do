/**
 * Helius Blockchain Service
 * Implements IBlockchainService interface for Solana via Helius
 */

import Bottleneck from 'bottleneck';
import { Connection, PublicKey, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { IBlockchainService } from '../../core/interfaces';
import { WalletPortfolioDTO } from '../../shared/types';
import { HeliusApiError } from '../../shared/errors';
import logger from '../../shared/utils/logger';
import { retryWithBackoff } from '../../shared/utils';

// Default SOL price (updated periodically via CoinGecko)
const DEFAULT_SOL_PRICE = 200;
const SOL_PRICE_UPDATE_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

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
    private solPriceUpdateTimer: ReturnType<typeof setInterval> | null = null;

    constructor(config: HeliusServiceConfig) {
        this.rpcUrl =
            config.rpcUrl || `https://mainnet.helius-rpc.com/?api-key=${config.apiKey}`;

        this.connection = new Connection(this.rpcUrl, 'confirmed');

        this.limiter = new Bottleneck({
            minTime: config.rateLimit?.minTime ?? 100,
            maxConcurrent: config.rateLimit?.maxConcurrent ?? 5,
        });

        logger.info('✅ Helius blockchain service initialized');

        // Start periodic SOL price updates
        this.startSolPriceUpdates();
    }

    async getWalletBalance(address: string): Promise<number> {
        try {
            const publicKey = new PublicKey(address);
            const balance = await retryWithBackoff(
                () => this.limiter.schedule(() => this.connection.getBalance(publicKey)),
                3,
                1000
            );
            return balance / LAMPORTS_PER_SOL;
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
     * Update SOL price (can be called by external price service)
     */
    updateSolPrice(price: number): void {
        this.solPrice = price;
        logger.debug(`Updated SOL price to $${price}`);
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

            this.updateSolPrice(price);
        } catch (error) {
            logger.warn('Failed to fetch SOL price for HeliusService, keeping current value:', error);
        }
    }

    /**
     * Start periodic SOL price updates
     */
    private startSolPriceUpdates(): void {
        // Delay initial fetch by 30s to avoid competing with WebhookProcessor
        // for CoinGecko free-tier rate limit (30 req/min)
        setTimeout(() => this.fetchSolPrice(), 30_000);
        this.solPriceUpdateTimer = setInterval(() => {
            this.fetchSolPrice();
        }, SOL_PRICE_UPDATE_INTERVAL_MS);
    }

    /**
     * Stop SOL price updates (for cleanup)
     */
    stopSolPriceUpdates(): void {
        if (this.solPriceUpdateTimer) {
            clearInterval(this.solPriceUpdateTimer);
            this.solPriceUpdateTimer = null;
        }
    }
}
