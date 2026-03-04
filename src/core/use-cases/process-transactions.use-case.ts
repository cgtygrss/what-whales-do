/**
 * Process Transactions Use Case
 * Main business logic for processing incoming transactions
 */

import {
    ITransactionRepository,
    IWhaleRepository,
    IEventBus,
    IUseCase,
    ProcessedTransactionsResult,
} from '../interfaces';
import { ParsedTransactionDTO, AppConfig, AlertType, WhaleEntity } from '../../shared/types';
import { Transaction } from '../entities/transaction.entity';
import {
    TransactionProcessedEvent,
    AlertTriggeredEvent,
    WhaleDetectedEvent,
    NewWhaleRegisteredEvent,
    WhaleActivityEvent,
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
        >,
        private readonly whaleRepository?: IWhaleRepository
    ) {
        logger.info('ProcessTransactionsUseCase initialized');
    }

    async execute(
        input: ProcessTransactionsInput
    ): Promise<ProcessedTransactionsResult> {
        const { transactions, hasSubscribers = true } = input;
        const whaleTransactions: ParsedTransactionDTO[] = [];
        const newWhales: Set<string> = new Set();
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
            return {
                whaleTransactions,
                newWhales: Array.from(newWhales),
                totalProcessed,
            };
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

            if (result.newWhaleAddress) {
                newWhales.add(result.newWhaleAddress);
            }
        }

        // Cleanup caches periodically
        this.cleanupCaches();

        return {
            whaleTransactions,
            newWhales: Array.from(newWhales),
            totalProcessed,
        };
    }

    private async processTransaction(tx: ParsedTransactionDTO): Promise<{
        processed: boolean;
        isAlert: boolean;
        newWhaleAddress?: string;
    }> {
        // Skip if already processed in memory
        if (this.processedSignatures.has(tx.signature)) {
            return { processed: false, isAlert: false, newWhaleAddress: undefined };
        }

        // Check if exists in database
        const exists = await this.transactionRepository.exists(tx.signature);
        if (exists) {
            this.processedSignatures.add(tx.signature);
            return { processed: false, isAlert: false, newWhaleAddress: undefined };
        }

        // Skip if below minimum save threshold
        if (tx.amountUsd < this.config.dbSaveThresholdUsd) {
            return { processed: false, isAlert: false, newWhaleAddress: undefined };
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
            return { processed: false, isAlert: false, newWhaleAddress: undefined };
        }

        let newWhaleAddress: string | undefined;
        if (isWhaleTransaction) {
            newWhaleAddress = await this.upsertWhaleFromTransaction(tx);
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
            newWhaleAddress,
        };
    }

    private async upsertWhaleFromTransaction(tx: ParsedTransactionDTO): Promise<string | undefined> {
        if (!this.whaleRepository) {
            return undefined;
        }

        try {
            const existing = await this.whaleRepository.findByAddress(tx.walletAddress);

            if (existing) {
                const updatedWhale: WhaleEntity = {
                    ...existing,
                    lastActivity: tx.timestamp,
                    totalVolumeSol: existing.totalVolumeSol + tx.amountSol,
                    totalVolumeUsd: existing.totalVolumeUsd + tx.amountUsd,
                    transactionCount: existing.transactionCount + 1,
                    largestTransactionSol: Math.max(existing.largestTransactionSol, tx.amountSol),
                    score: this.calculateWhaleScore(
                        existing.totalVolumeUsd + tx.amountUsd,
                        existing.transactionCount + 1,
                        Math.max(existing.largestTransactionSol, tx.amountSol)
                    ),
                    isTracked: true,
                };

                const savedWhale = await this.whaleRepository.save(updatedWhale);

                this.eventBus.publish(
                    new WhaleDetectedEvent({
                        transaction: tx,
                        walletAddress: tx.walletAddress,
                        isNewWhale: false,
                    })
                );
                this.eventBus.publish(
                    new WhaleActivityEvent({
                        whale: savedWhale,
                        transaction: tx,
                    })
                );

                return undefined;
            }

            const whale: WhaleEntity = {
                address: tx.walletAddress,
                firstSeen: tx.timestamp,
                lastActivity: tx.timestamp,
                totalVolumeSol: tx.amountSol,
                totalVolumeUsd: tx.amountUsd,
                transactionCount: 1,
                largestTransactionSol: tx.amountSol,
                balanceSol: 0,
                balanceUsd: 0,
                tags: ['auto-detected'],
                score: this.calculateWhaleScore(tx.amountUsd, 1, tx.amountSol),
                isTracked: true,
                notes: '',
            };

            const savedWhale = await this.whaleRepository.save(whale);

            this.eventBus.publish(
                new WhaleDetectedEvent({
                    transaction: tx,
                    walletAddress: tx.walletAddress,
                    isNewWhale: true,
                })
            );
            this.eventBus.publish(new NewWhaleRegisteredEvent({ whale: savedWhale }));
            this.eventBus.publish(
                new WhaleActivityEvent({
                    whale: savedWhale,
                    transaction: tx,
                })
            );

            logger.info(`🐋 Registered whale wallet ${tx.walletAddress.slice(0, 8)}...`);

            return tx.walletAddress;
        } catch (error) {
            logger.error(`Failed to upsert whale ${tx.walletAddress}:`, error);
            return undefined;
        }
    }

    private calculateWhaleScore(totalVolumeUsd: number, transactionCount: number, largestTransactionSol: number): number {
        const volumeScore = Math.min(totalVolumeUsd / 100_000, 50);
        const activityScore = Math.min(transactionCount * 2, 25);
        const sizeScore = Math.min(largestTransactionSol / 100, 25);
        return Math.round(volumeScore + activityScore + sizeScore);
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
