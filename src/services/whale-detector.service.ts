import { getConfig } from '../config';
import logger from '../utils/logger';
import { ParsedTransaction } from '../types';
import { whaleRepository } from '../repositories/whale.repository';
import { transactionRepository } from '../repositories/transaction.repository';
import { heliusService } from './helius.service';

/**
 * Whale detection service - analyzes transactions to identify whale activity
 */
export class WhaleDetectorService {
    private thresholdSol: number;
    private thresholdUsd: number;
    private minBalanceSol: number;
    private minBalanceUsd: number;
    private processedSignatures: Set<string> = new Set();

    constructor() {
        const config = getConfig();
        this.thresholdSol = config.whaleThresholdSol;
        this.thresholdUsd = config.whaleThresholdUsd;
        this.minBalanceSol = config.whaleMinBalanceSol;
        this.minBalanceUsd = config.whaleMinBalanceUsd;

        logger.info(`Whale detector initialized with thresholds: ${this.thresholdSol} SOL / $${this.thresholdUsd} USD`);
        logger.info(`Whale balance thresholds: ${this.minBalanceSol} SOL / $${this.minBalanceUsd} USD`);
    }

    /**
     * Check if a transaction qualifies as whale activity
     */
    isWhaleTransaction(transaction: ParsedTransaction): boolean {
        // Check SOL threshold
        if (transaction.amountSol >= this.thresholdSol) {
            return true;
        }

        // Check USD threshold
        if (transaction.amountUsd >= this.thresholdUsd) {
            return true;
        }

        return false;
    }

    private processedWallets: Map<string, { lastBalanceCheck: number; solBalance: number; usdValue: number }> = new Map();

    /**
     * Process multiple transactions and detect whales
     */
    async processTransactions(transactions: ParsedTransaction[]): Promise<{
        whaleTransactions: ParsedTransaction[];
        newWhales: string[];
        totalProcessed: number;
    }> {
        const whaleTransactions: ParsedTransaction[] = [];
        const newWhales: string[] = [];
        let totalProcessed = 0;

        for (const tx of transactions) {
            // Skip already processed transactions
            if (this.processedSignatures.has(tx.signature)) {
                continue;
            }

            // Check if transaction already exists in DB
            const exists = await transactionRepository.exists(tx.signature);
            if (exists) {
                this.processedSignatures.add(tx.signature);
                continue;
            }

            // 1. Check if it's a whale transaction based on size
            let isWhale = this.isWhaleTransaction(tx);
            let portfolio: { solBalance: number; totalUsdValue: number } | null = null;

            // 2. If not a whale transaction, check if the wallet itself is a whale
            // We cache balance checks for 10 minutes to avoid hitting rate limits
            const walletCache = this.processedWallets.get(tx.walletAddress);
            const now = Date.now();
            const shouldCheckBalance = !walletCache || (now - walletCache.lastBalanceCheck > 10 * 60 * 1000);

            if (shouldCheckBalance || isWhale) {
                portfolio = await heliusService.getWalletPortfolio(tx.walletAddress);
                this.processedWallets.set(tx.walletAddress, {
                    lastBalanceCheck: now,
                    solBalance: portfolio.solBalance,
                    usdValue: portfolio.totalUsdValue
                });
            } else if (walletCache) {
                portfolio = { solBalance: walletCache.solBalance, totalUsdValue: walletCache.usdValue };
            }

            // Check if wallet balance makes it a whale
            if (portfolio && (portfolio.solBalance >= this.minBalanceSol || portfolio.totalUsdValue >= this.minBalanceUsd)) {
                isWhale = true;
            }

            // Save transaction
            await transactionRepository.save(tx, isWhale);
            this.processedSignatures.add(tx.signature);
            totalProcessed++;

            if (isWhale) {
                whaleTransactions.push(tx);

                // Check if this is a new whale
                const existingWhale = await whaleRepository.findByAddress(tx.walletAddress);
                if (!existingWhale) {
                    newWhales.push(tx.walletAddress);
                }

                // Update or create whale record with balance info
                await whaleRepository.upsertFromTransaction(
                    tx.walletAddress,
                    tx,
                    isWhale,
                    portfolio?.solBalance,
                    portfolio?.totalUsdValue
                );

                const balanceText = portfolio
                    ? ` (Balance: ${portfolio.solBalance.toFixed(0)} SOL / $${(portfolio.totalUsdValue / 1000).toFixed(1)}k)`
                    : '';

                logger.info(
                    `🐋 Whale activity detected! ${tx.type} ${tx.amountSol.toFixed(2)} SOL ($${tx.amountUsd.toFixed(2)}) by ${tx.walletAddress.slice(0, 8)}...${balanceText}`
                );
            }
        }

        // Clean up caches
        if (this.processedSignatures.size > 10000) {
            const sigArray = Array.from(this.processedSignatures);
            this.processedSignatures = new Set(sigArray.slice(-5000));
        }

        if (this.processedWallets.size > 5000) {
            // Remove oldest entries
            const walletEntries = Array.from(this.processedWallets.entries());
            this.processedWallets = new Map(walletEntries.slice(-2500));
        }

        return { whaleTransactions, newWhales, totalProcessed };
    }

    /**
     * Analyze a wallet to determine if it's a whale
     */
    async analyzeWallet(
        address: string,
        transactions: ParsedTransaction[]
    ): Promise<{
        isWhale: boolean;
        score: number;
        stats: {
            totalVolumeSol: number;
            totalVolumeUsd: number;
            transactionCount: number;
            largestTransaction: number;
            avgTransactionSize: number;
            balanceSol: number;
            balanceUsd: number;
        };
    }> {
        let totalVolumeSol = 0;
        let totalVolumeUsd = 0;
        let largestTransaction = 0;
        let whaleTransactionCount = 0;

        for (const tx of transactions) {
            if (tx.walletAddress === address) {
                totalVolumeSol += tx.amountSol;
                totalVolumeUsd += tx.amountUsd;
                if (tx.amountSol > largestTransaction) {
                    largestTransaction = tx.amountSol;
                }
                if (this.isWhaleTransaction(tx)) {
                    whaleTransactionCount++;
                }
            }
        }

        const portfolio = await heliusService.getWalletPortfolio(address);
        const transactionCount = transactions.length;
        const avgTransactionSize = transactionCount > 0 ? totalVolumeSol / transactionCount : 0;

        // Calculate whale score (0-100)
        let score = 0;

        // Volume score (0-30)
        if (totalVolumeSol >= 10000) score += 30;
        else if (totalVolumeSol >= 1000) score += 20;
        else if (totalVolumeSol >= 100) score += 10;

        // Balance score (0-40)
        if (portfolio.solBalance >= this.minBalanceSol * 10 || portfolio.totalUsdValue >= this.minBalanceUsd * 10) score += 40;
        else if (portfolio.solBalance >= this.minBalanceSol || portfolio.totalUsdValue >= this.minBalanceUsd) score += 30;
        else if (portfolio.solBalance >= this.minBalanceSol / 2 || portfolio.totalUsdValue >= this.minBalanceUsd / 2) score += 15;

        // Transaction count score (0-30)
        if (whaleTransactionCount >= 50) score += 30;
        else if (whaleTransactionCount >= 20) score += 20;
        else if (whaleTransactionCount >= 5) score += 15;
        else if (whaleTransactionCount >= 1) score += 10;

        const isWhale = score >= 50 || whaleTransactionCount >= 1 || portfolio.solBalance >= this.minBalanceSol || portfolio.totalUsdValue >= this.minBalanceUsd;

        return {
            isWhale,
            score: Math.min(100, score),
            stats: {
                totalVolumeSol,
                totalVolumeUsd,
                transactionCount,
                largestTransaction,
                avgTransactionSize,
                balanceSol: portfolio.solBalance,
                balanceUsd: portfolio.totalUsdValue,
            },
        };
    }

    /**
     * Get detection statistics
     */
    async getStats(): Promise<{
        totalWhales: number;
        recentWhaleTransactions: number;
        thresholds: { sol: number; usd: number };
    }> {
        const totalWhales = await whaleRepository.getCount();
        const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const recentTransactions = await transactionRepository.getWhaleTransactions(oneDayAgo);

        return {
            totalWhales,
            recentWhaleTransactions: recentTransactions.length,
            thresholds: {
                sol: this.thresholdSol,
                usd: this.thresholdUsd,
            },
        };
    }

    /**
     * Update detection thresholds
     */
    setThresholds(sol?: number, usd?: number): void {
        if (sol !== undefined) {
            this.thresholdSol = sol;
        }
        if (usd !== undefined) {
            this.thresholdUsd = usd;
        }
        logger.info(`Thresholds updated: ${this.thresholdSol} SOL / $${this.thresholdUsd} USD`);
    }

    /**
     * Clear processed signatures cache
     */
    clearCache(): void {
        this.processedSignatures.clear();
        logger.debug('Whale detector cache cleared');
    }
}

export const whaleDetectorService = new WhaleDetectorService();
export default whaleDetectorService;
