/**
 * Process Transactions Use Case
 * Main business logic for processing incoming transactions
 */

import {
    IWhaleRepository,
    ITransactionRepository,
    IBlockchainService,
    IEventBus,
    IUseCase,
    ProcessedTransactionsResult,
} from '../interfaces';
import { ParsedTransactionDTO, AppConfig, AlertType } from '../../shared/types';
import { Whale } from '../entities/whale.entity';
import { Transaction } from '../entities/transaction.entity';
import {
    TransactionProcessedEvent,
    WhaleDetectedEvent,
    AlertTriggeredEvent,
    NewWhaleRegisteredEvent,
} from '../events';
import logger from '../../shared/utils/logger';

interface ProcessTransactionsInput {
    transactions: ParsedTransactionDTO[];
    /** When false, skips expensive RPC calls (getWalletPortfolio) to save Helius credits */
    hasSubscribers?: boolean;
}

export class ProcessTransactionsUseCase
    implements IUseCase<ProcessTransactionsInput, ProcessedTransactionsResult> {
    private processedSignatures: Set<string> = new Set();
    private walletBalanceCache: Map<
        string,
        { lastCheck: number; solBalance: number; usdValue: number }
    > = new Map();

    private readonly BALANCE_CACHE_TTL = 30 * 60 * 1000; // 30 minutes (longer TTL to save credits)
    private readonly MAX_PROCESSED_CACHE = 10000;
    private readonly MAX_WALLET_CACHE = 5000;

    constructor(
        private readonly whaleRepository: IWhaleRepository,
        private readonly transactionRepository: ITransactionRepository,
        private readonly blockchainService: IBlockchainService,
        private readonly eventBus: IEventBus,
        private readonly config: Pick<
            AppConfig,
            | 'whaleThresholdSol'
            | 'whaleThresholdUsd'
            | 'whaleMinBalanceSol'
            | 'whaleMinBalanceUsd'
            | 'alertThresholdUsd'
            | 'whaleCheckThresholdUsd'
            | 'dbSaveThresholdUsd'
        >
    ) {
        logger.info('ProcessTransactionsUseCase initialized');
    }

    async execute(
        input: ProcessTransactionsInput
    ): Promise<ProcessedTransactionsResult> {
        const { transactions, hasSubscribers = true } = input;
        const whaleTransactions: ParsedTransactionDTO[] = [];
        const newWhales: string[] = [];
        let totalProcessed = 0;

        if (!hasSubscribers) {
            // No subscribers → minimal processing, save to DB only, skip all RPC calls
            logger.debug(`💤 No subscribers — saving ${transactions.length} tx(s) to DB only (no RPC calls)`);
            for (const tx of transactions) {
                if (this.processedSignatures.has(tx.signature)) continue;
                if (tx.amountUsd < this.config.dbSaveThresholdUsd) continue;

                const exists = await this.transactionRepository.exists(tx.signature);
                if (exists) {
                    this.processedSignatures.add(tx.signature);
                    continue;
                }

                this.processedSignatures.add(tx.signature);

                const transactionEntity = new Transaction({
                    signature: tx.signature,
                    type: tx.type,
                    walletAddress: tx.walletAddress,
                    tokenMint: tx.tokenMint,
                    tokenSymbol: tx.tokenSymbol,
                    tokenName: tx.tokenName,
                    amountToken: tx.amountToken,
                    amountSol: tx.amountSol,
                    amountUsd: tx.amountUsd,
                    timestamp: tx.timestamp,
                    slot: tx.slot,
                    fromToken: tx.fromToken,
                    toToken: tx.toToken,
                    alertType: undefined,
                    tweeted: false,
                    telegramSent: false,
                    isWhaleTransaction: false,
                });

                await this.transactionRepository.save(transactionEntity.toEntity());
                totalProcessed++;
            }

            this.cleanupCaches();
            return { whaleTransactions, newWhales, totalProcessed };
        }

        // Subscribers exist → full processing with whale detection & alerts
        for (const tx of transactions) {
            const result = await this.processTransaction(tx);

            if (result.processed) {
                totalProcessed++;
            }

            if (result.isAlert) {
                whaleTransactions.push(tx);
            }

            if (result.isNewWhale) {
                newWhales.push(tx.walletAddress);
            }
        }

        // Cleanup caches periodically
        this.cleanupCaches();

        return { whaleTransactions, newWhales, totalProcessed };
    }

    private async processTransaction(tx: ParsedTransactionDTO): Promise<{
        processed: boolean;
        isAlert: boolean;
        isNewWhale: boolean;
        isWhale: boolean;
    }> {
        // Skip if already processed in memory
        if (this.processedSignatures.has(tx.signature)) {
            return { processed: false, isAlert: false, isNewWhale: false, isWhale: false };
        }

        // Check if exists in database
        const exists = await this.transactionRepository.exists(tx.signature);
        if (exists) {
            this.processedSignatures.add(tx.signature);
            return { processed: false, isAlert: false, isNewWhale: false, isWhale: false };
        }

        // Skip if below minimum save threshold
        if (tx.amountUsd < this.config.dbSaveThresholdUsd) {
            return { processed: false, isAlert: false, isNewWhale: false, isWhale: false };
        }

        let isWhale = false;
        let isNewWhale = false;
        let alertType: AlertType | undefined;
        let portfolio: { solBalance: number; totalUsdValue: number } | null = null;

        // Check if meets alert threshold
        if (tx.amountUsd >= this.config.alertThresholdUsd) {
            alertType = 'HIGH_VALUE';

            // Check balance for potential whale if meets whale check threshold
            if (tx.amountUsd >= this.config.whaleCheckThresholdUsd) {
                portfolio = await this.getWalletPortfolio(tx.walletAddress);

                if (
                    portfolio &&
                    (portfolio.solBalance >= this.config.whaleMinBalanceSol ||
                        portfolio.totalUsdValue >= this.config.whaleMinBalanceUsd)
                ) {
                    isWhale = true;
                    alertType = 'WHALE';
                }
            }
        }

        // Create transaction entity
        const transactionEntity = new Transaction({
            signature: tx.signature,
            type: tx.type,
            walletAddress: tx.walletAddress,
            tokenMint: tx.tokenMint,
            tokenSymbol: tx.tokenSymbol,
            tokenName: tx.tokenName,
            amountToken: tx.amountToken,
            amountSol: tx.amountSol,
            amountUsd: tx.amountUsd,
            timestamp: tx.timestamp,
            slot: tx.slot,
            fromToken: tx.fromToken,
            toToken: tx.toToken,
            alertType,
            tweeted: false,
            telegramSent: false,
            isWhaleTransaction: isWhale,
        });

        // Save transaction
        try {
            await this.transactionRepository.save(transactionEntity.toEntity());
            // Only mark as processed after successful save
            this.processedSignatures.add(tx.signature);
        } catch (error) {
            logger.error(`Failed to save transaction ${tx.signature}:`, error);
            return { processed: false, isAlert: false, isNewWhale: false, isWhale: false };
        }

        // Publish processed event
        this.eventBus.publish(
            new TransactionProcessedEvent({
                transaction: tx,
                isWhale,
                alertType,
            })
        );

        // Handle whale logic
        if (isWhale) {
            isNewWhale = await this.handleWhaleTransaction(
                tx,
                portfolio?.solBalance,
                portfolio?.totalUsdValue
            );

            // Publish whale detected event
            this.eventBus.publish(
                new WhaleDetectedEvent({
                    transaction: tx,
                    walletAddress: tx.walletAddress,
                    isNewWhale,
                })
            );
        }

        // Publish alert event if applicable
        if (alertType) {
            this.eventBus.publish(
                new AlertTriggeredEvent({
                    transaction: tx,
                    alertType,
                })
            );

            logger.info(
                `${alertType === 'WHALE' ? '🐋 Whale' : '💰 High-value'} activity: ${tx.type} ${tx.amountSol.toFixed(2)} SOL ($${tx.amountUsd.toFixed(2)}) by ${tx.walletAddress.slice(0, 8)}...`
            );
        }

        return {
            processed: true,
            isAlert: !!alertType,
            isNewWhale,
            isWhale,
        };
    }

    private async handleWhaleTransaction(
        tx: ParsedTransactionDTO,
        balanceSol?: number,
        balanceUsd?: number
    ): Promise<boolean> {
        const existingWhale = await this.whaleRepository.findByAddress(tx.walletAddress);

        if (existingWhale) {
            // Update existing whale
            const whale = new Whale(existingWhale);
            whale.recordTransaction(tx.amountSol, tx.amountUsd);

            if (balanceSol !== undefined && balanceUsd !== undefined) {
                whale.updateBalance(balanceSol, balanceUsd);
            }

            await this.whaleRepository.save(whale.toEntity());
            return false;
        }

        // Create new whale
        const newWhale = Whale.createFromTransaction(
            tx.walletAddress,
            tx.amountSol,
            tx.amountUsd,
            balanceSol,
            balanceUsd
        );

        await this.whaleRepository.save(newWhale.toEntity());

        // Publish new whale event
        this.eventBus.publish(
            new NewWhaleRegisteredEvent({ whale: newWhale.toEntity() })
        );

        logger.info(`🐋 New whale detected and saved: ${tx.walletAddress}`);
        return true;
    }

    private async getWalletPortfolio(
        address: string
    ): Promise<{ solBalance: number; totalUsdValue: number } | null> {
        const cached = this.walletBalanceCache.get(address);
        const now = Date.now();

        if (cached && now - cached.lastCheck < this.BALANCE_CACHE_TTL) {
            return { solBalance: cached.solBalance, totalUsdValue: cached.usdValue };
        }

        try {
            const portfolio = await this.blockchainService.getWalletPortfolio(address);

            this.walletBalanceCache.set(address, {
                lastCheck: now,
                solBalance: portfolio.solBalance,
                usdValue: portfolio.totalUsdValue,
            });

            return portfolio;
        } catch (error) {
            logger.error(`Failed to get wallet portfolio for ${address}:`, error);
            return null;
        }
    }

    private cleanupCaches(): void {
        // Cleanup processed signatures cache
        if (this.processedSignatures.size > this.MAX_PROCESSED_CACHE) {
            const sigArray = Array.from(this.processedSignatures);
            this.processedSignatures = new Set(sigArray.slice(-this.MAX_PROCESSED_CACHE / 2));
        }

        // Cleanup wallet balance cache
        if (this.walletBalanceCache.size > this.MAX_WALLET_CACHE) {
            const entries = Array.from(this.walletBalanceCache.entries());
            this.walletBalanceCache = new Map(entries.slice(-this.MAX_WALLET_CACHE / 2));
        }
    }

    /**
     * Check if a transaction qualifies as whale activity based on thresholds
     */
    isWhaleTransaction(tx: ParsedTransactionDTO): boolean {
        return (
            tx.amountSol >= this.config.whaleThresholdSol ||
            tx.amountUsd >= this.config.whaleThresholdUsd
        );
    }
}
