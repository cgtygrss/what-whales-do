/**
 * Process Transactions Use Case
 * Main business logic for processing incoming transactions
 */

import {
    ITransactionRepository,
    IEventBus,
    IUseCase,
    ProcessedTransactionsResult,
} from '../interfaces';
import { ParsedTransactionDTO, AppConfig, AlertType } from '../../shared/types';
import { Transaction } from '../entities/transaction.entity';
import {
    TransactionProcessedEvent,
    AlertTriggeredEvent,
} from '../events';
import logger from '../../shared/utils/logger';

interface ProcessTransactionsInput {
    transactions: ParsedTransactionDTO[];
    /** When false, skips alerts (no subscribers to receive them) */
    hasSubscribers?: boolean;
}

export class ProcessTransactionsUseCase
    implements IUseCase<ProcessTransactionsInput, ProcessedTransactionsResult> {
    private processedSignatures: Set<string> = new Set();

    private readonly MAX_PROCESSED_CACHE = 10000;

    constructor(
        private readonly transactionRepository: ITransactionRepository,
        private readonly eventBus: IEventBus,
        private readonly config: Pick<
            AppConfig,
            | 'alertThresholdUsd'
            | 'whaleThresholdUsd'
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
            // No subscribers — minimal processing, save to DB only
            logger.debug(`💤 No subscribers — saving ${transactions.length} tx(s) to DB only`);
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

        // Subscribers exist — full processing with alerts
        for (const tx of transactions) {
            const result = await this.processTransaction(tx);

            if (result.processed) {
                totalProcessed++;
            }

            if (result.isAlert) {
                whaleTransactions.push(tx);
            }
        }

        // Cleanup caches periodically
        this.cleanupCaches();

        return { whaleTransactions, newWhales, totalProcessed };
    }

    private async processTransaction(tx: ParsedTransactionDTO): Promise<{
        processed: boolean;
        isAlert: boolean;
    }> {
        // Skip if already processed in memory
        if (this.processedSignatures.has(tx.signature)) {
            return { processed: false, isAlert: false };
        }

        // Check if exists in database
        const exists = await this.transactionRepository.exists(tx.signature);
        if (exists) {
            this.processedSignatures.add(tx.signature);
            return { processed: false, isAlert: false };
        }

        // Skip if below minimum save threshold
        if (tx.amountUsd < this.config.dbSaveThresholdUsd) {
            return { processed: false, isAlert: false };
        }

        // Determine alert type purely by transaction amount
        let alertType: AlertType | undefined;
        let isWhaleTransaction = false;

        if (tx.amountUsd >= this.config.whaleThresholdUsd) {
            // Very large transaction ("whale" tier)
            alertType = 'WHALE';
            isWhaleTransaction = true;
        } else if (tx.amountUsd >= this.config.alertThresholdUsd) {
            // Large transaction (above alert threshold)
            alertType = 'HIGH_VALUE';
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
            isWhaleTransaction,
        });

        // Save transaction
        try {
            await this.transactionRepository.save(transactionEntity.toEntity());
            this.processedSignatures.add(tx.signature);
        } catch (error) {
            logger.error(`Failed to save transaction ${tx.signature}:`, error);
            return { processed: false, isAlert: false };
        }

        // Publish processed event
        this.eventBus.publish(
            new TransactionProcessedEvent({
                transaction: tx,
                isWhale: isWhaleTransaction,
                alertType,
            })
        );

        // Publish alert event if applicable
        if (alertType) {
            this.eventBus.publish(
                new AlertTriggeredEvent({
                    transaction: tx,
                    alertType,
                })
            );

            logger.info(
                `${alertType === 'WHALE' ? '🐋 Whale' : '💰 Large'} transaction: ${tx.type} ${tx.amountSol.toFixed(2)} SOL ($${tx.amountUsd.toFixed(2)}) by ${tx.walletAddress.slice(0, 8)}...`
            );
        }

        return {
            processed: true,
            isAlert: !!alertType,
        };
    }

    private cleanupCaches(): void {
        // Cleanup processed signatures cache
        if (this.processedSignatures.size > this.MAX_PROCESSED_CACHE) {
            const sigArray = Array.from(this.processedSignatures);
            this.processedSignatures = new Set(sigArray.slice(-this.MAX_PROCESSED_CACHE / 2));
        }
    }

    /**
     * Check if a transaction qualifies as a large (alertable) transaction
     */
    isLargeTransaction(tx: ParsedTransactionDTO): boolean {
        return tx.amountUsd >= this.config.alertThresholdUsd;
    }
}
