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

// Default SOL price (should be updated from price API)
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

    constructor(config: HeliusServiceConfig) {
        this.rpcUrl =
            config.rpcUrl || `https://mainnet.helius-rpc.com/?api-key=${config.apiKey}`;

        this.connection = new Connection(this.rpcUrl, 'confirmed');

        this.limiter = new Bottleneck({
            minTime: config.rateLimit?.minTime ?? 100,
            maxConcurrent: config.rateLimit?.maxConcurrent ?? 5,
        });

        logger.info('✅ Helius blockchain service initialized');
    }

    async getWalletBalance(address: string): Promise<number> {
        try {
            const publicKey = new PublicKey(address);
            const balance = await this.limiter.schedule(() => 
                this.connection.getBalance(publicKey)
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
}
