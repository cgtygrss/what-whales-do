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
import {
    ParsedTransactionDTO,
    AppConfig,
    AlertType,
    WhaleEntity,
    AlertQualityMetadata,
    TransactionEntity,
} from '../../shared/types';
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
            | 'minAlertQualityScore'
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

        const alertMetadata = alertType
            ? await this.buildAlertMetadata(tx, alertType)
            : undefined;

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
            alertMetadata,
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

        const shouldTriggerAlert =
            !!alertType
            && !!alertMetadata
            && alertMetadata.confidenceScore >= this.config.minAlertQualityScore;

        // Publish alert event if applicable
        if (shouldTriggerAlert && alertType) {
            tx.alertMetadata = alertMetadata;
            this.eventBus.publish(
                new AlertTriggeredEvent({
                    transaction: tx,
                    alertType,
                })
            );

            logger.info(
                `${alertType === 'WHALE' ? '🐋 Whale' : '💰 Large'} transaction: ${tx.type} ${tx.amountSol.toFixed(2)} SOL ($${tx.amountUsd.toFixed(2)}) by ${tx.walletAddress.slice(0, 8)}... [quality=${alertMetadata.confidenceScore}]`
            );
        } else if (alertType && alertMetadata) {
            logger.debug(
                `⏭️ Alert skipped due to low quality (${alertMetadata.confidenceScore} < ${this.config.minAlertQualityScore}) for ${tx.signature}`
            );
        }

        return {
            processed: true,
            isAlert: shouldTriggerAlert,
            newWhaleAddress,
        };
    }

    private async buildAlertMetadata(
        tx: ParsedTransactionDTO,
        alertType: AlertType
    ): Promise<AlertQualityMetadata> {
        const reasons: string[] = [];

        const threshold = alertType === 'WHALE'
            ? this.config.whaleThresholdUsd
            : this.config.alertThresholdUsd;

        const sizeMultiple = threshold > 0 ? tx.amountUsd / threshold : 1;
        const sizeScore = Math.min(40, sizeMultiple * 20);

        if (sizeMultiple >= 1) {
            reasons.push(`Size ${sizeMultiple.toFixed(1)}x over ${alertType === 'WHALE' ? 'whale' : 'alert'} threshold`);
        }

        const recentWalletTransactions = await this.transactionRepository.getByWallet(tx.walletAddress, 20);
        const since24h = Date.now() - 24 * 60 * 60 * 1000;
        const recent24h = recentWalletTransactions.filter(
            (walletTx) => walletTx.timestamp.getTime() >= since24h
        );
        const wallet24hTxCount = recent24h.length;
        const wallet24hVolumeUsd = recent24h.reduce((sum, walletTx) => sum + walletTx.amountUsd, 0);

        const activityScore = Math.min(20, wallet24hTxCount * 4);
        if (wallet24hTxCount > 0) {
            reasons.push(`Wallet has ${wallet24hTxCount} large tx in last 24h`);
        }

        let whaleReputationScore = 0;
        let walletWhaleScore: number | undefined;

        if (this.whaleRepository) {
            const whale = await this.whaleRepository.findByAddress(tx.walletAddress);
            if (whale) {
                walletWhaleScore = whale.score;
                whaleReputationScore = Math.min(30, (whale.score / 100) * 30);
                reasons.push(`Known whale wallet (score ${whale.score})`);

                // Boost confidence for verified non-bot whales
                if (whale.isVerifiedWhale) {
                    whaleReputationScore += 10;
                    reasons.push('Verified non-bot whale');
                }

                // Boost for profitable tracked whales
                if (whale.realizedPnlUsd && whale.realizedPnlUsd > 10_000) {
                    whaleReputationScore += 5;
                    reasons.push(`Profitable whale (+${Math.round(whale.realizedPnlUsd).toLocaleString('en-US')} USD realized)`);
                }

                // Penalize likely bot wallets
                if (whale.botScore !== undefined && whale.botScore >= 60) {
                    whaleReputationScore = Math.max(0, whaleReputationScore - 15);
                    reasons.push(`Likely bot (bot score ${whale.botScore})`);
                }

                // Boost for repeat verified appearances
                if (whale.verifiedAppearances && whale.verifiedAppearances >= 3) {
                    whaleReputationScore += 5;
                    reasons.push(`Repeat whale (${whale.verifiedAppearances} verified appearances)`);
                }

                // Add behavioral context
                if (whale.behaviorTag) {
                    reasons.push(`Behavior: ${whale.behaviorTag}`);
                }
            }
        }

        const tierScore = alertType === 'WHALE' ? 20 : 10;
        let confidenceScore = Math.round(tierScore + sizeScore + activityScore + whaleReputationScore);
        confidenceScore = Math.max(0, Math.min(100, confidenceScore));

        if (reasons.length === 0) {
            reasons.push('Large notional transaction detected');
        }

        return {
            confidenceScore,
            reasons,
            wallet24hTxCount,
            wallet24hVolumeUsd,
            walletWhaleScore,
        };
    }

    private async upsertWhaleFromTransaction(tx: ParsedTransactionDTO): Promise<string | undefined> {
        if (!this.whaleRepository) {
            return undefined;
        }

        try {
            // Run lightweight bot detection on the wallet's recent history
            const recentTxs = await this.transactionRepository.getByWallet(tx.walletAddress, 30);
            const botAnalysis = this.analyzeBotLikelihood(recentTxs);
            const behaviorTag = this.classifyWalletBehavior(recentTxs);
            const pnlAnalysis = this.estimateWalletPnl(recentTxs);

            const existing = await this.whaleRepository.findByAddress(tx.walletAddress);

            if (existing) {
                const isNowVerified = !botAnalysis.isLikelyBot
                    && tx.amountUsd >= this.config.whaleThresholdUsd;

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
                    botScore: botAnalysis.botScore,
                    isVerifiedWhale: existing.isVerifiedWhale || isNowVerified,
                    behaviorTag,
                    realizedPnlUsd: pnlAnalysis.realizedPnlUsd,
                    winRate: pnlAnalysis.winRate,
                    verifiedAppearances: (existing.verifiedAppearances ?? 0)
                        + (isNowVerified ? 1 : 0),
                    lastAnalyzedAt: new Date(),
                };

                // Auto-tag based on behavior
                const tags = new Set(existing.tags);
                tags.add('auto-detected');
                if (isNowVerified) {
                    tags.add('verified-whale');
                    tags.delete('unverified');
                }
                if (botAnalysis.isLikelyBot) {
                    tags.add('likely-bot');
                } else {
                    tags.delete('likely-bot');
                    tags.add('human-likely');
                }
                if (pnlAnalysis.realizedPnlUsd > 50_000) {
                    tags.add('high-profit');
                }
                if (behaviorTag) {
                    tags.add(behaviorTag);
                }
                updatedWhale.tags = Array.from(tags);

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

                if (isNowVerified && !existing.isVerifiedWhale) {
                    logger.info(
                        `✅ Whale ${tx.walletAddress.slice(0, 8)}... promoted to verified (bot=${botAnalysis.botScore}, behavior=${behaviorTag})`
                    );
                }

                return undefined;
            }

            // New wallet — only track as verified if non-bot
            const isVerified = !botAnalysis.isLikelyBot;

            const initialTags = ['auto-detected'];
            if (isVerified) {
                initialTags.push('verified-whale', 'human-likely');
            } else {
                initialTags.push('likely-bot', 'unverified');
            }
            if (behaviorTag) {
                initialTags.push(behaviorTag);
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
                tags: initialTags,
                score: this.calculateWhaleScore(tx.amountUsd, 1, tx.amountSol),
                isTracked: true,
                notes: '',
                botScore: botAnalysis.botScore,
                isVerifiedWhale: isVerified,
                behaviorTag,
                realizedPnlUsd: pnlAnalysis.realizedPnlUsd,
                winRate: pnlAnalysis.winRate,
                verifiedAppearances: isVerified ? 1 : 0,
                lastAnalyzedAt: new Date(),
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

            const statusLabel = isVerified ? '✅ verified' : '🤖 unverified (likely bot)';
            logger.info(
                `🐋 Registered whale ${tx.walletAddress.slice(0, 8)}... [${statusLabel}, bot=${botAnalysis.botScore}, behavior=${behaviorTag}]`
            );

            return tx.walletAddress;
        } catch (error) {
            logger.error(`Failed to upsert whale ${tx.walletAddress}:`, error);
            return undefined;
        }
    }

    /**
     * Lightweight bot detection based on a wallet's recent transaction history.
     * Returns a bot score (0-100) and a boolean classification.
     */
    private analyzeBotLikelihood(transactions: TransactionEntity[]): {
        botScore: number;
        isLikelyBot: boolean;
    } {
        if (transactions.length < 2) {
            return { botScore: 0, isLikelyBot: false };
        }

        const ordered = [...transactions].sort(
            (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
        );

        let smallTradeCount = 0;
        const intervals: number[] = [];
        let prevMs: number | null = null;
        let buyCount = 0;
        let sellCount = 0;
        const tokenSet = new Set<string>();
        let totalVolumeUsd = 0;

        for (const tx of ordered) {
            totalVolumeUsd += tx.amountUsd;
            if (tx.amountUsd < 10_000) {
                smallTradeCount++;
            }
            if (tx.type === 'BUY') buyCount++;
            if (tx.type === 'SELL') sellCount++;

            if (tx.tokenMint) tokenSet.add(tx.tokenMint);
            if (tx.fromToken && tx.fromToken.mint !== 'So11111111111111111111111111111111111111112') {
                tokenSet.add(tx.fromToken.mint);
            }
            if (tx.toToken && tx.toToken.mint !== 'So11111111111111111111111111111111111111112') {
                tokenSet.add(tx.toToken.mint);
            }

            const ms = tx.timestamp.getTime();
            if (prevMs !== null) {
                const intervalMin = (ms - prevMs) / (1000 * 60);
                if (intervalMin > 0) {
                    intervals.push(intervalMin);
                }
            }
            prevMs = ms;
        }

        const txCount = ordered.length;
        const avgTxUsd = txCount > 0 ? totalVolumeUsd / txCount : 0;

        // Frequency score: many transactions = more bot-like
        const frequencyScore = Math.min(35, (txCount / 30) * 35);

        // Small trade ratio
        const smallRatio = txCount > 0 ? smallTradeCount / txCount : 0;
        const smallTradeScore = smallRatio * 20;

        // Token concentration: bots often spam 1-2 tokens
        const concentrationScore =
            tokenSet.size <= 2 && txCount >= 12 ? 15
            : tokenSet.size <= 3 && txCount >= 20 ? 10
            : 0;

        // Timing regularity (low coefficient of variation = machine-like)
        let regularityScore = 0;
        if (intervals.length >= 4) {
            const mean = intervals.reduce((s, v) => s + v, 0) / intervals.length;
            if (mean > 0) {
                const variance = intervals.reduce((s, v) => s + (v - mean) ** 2, 0) / intervals.length;
                const cv = Math.sqrt(variance) / mean;
                if (cv < 0.35) regularityScore = 20;
                else if (cv < 0.6) regularityScore = 10;
            }
        }

        // Buy/sell churn
        const buySellBalance = buyCount > 0 && sellCount > 0
            ? Math.min(buyCount, sellCount) / Math.max(buyCount, sellCount)
            : 0;
        const churnScore = buySellBalance >= 0.8 && txCount >= 20 ? 10 : 0;

        // Large average transaction size is anti-bot
        const sizePenalty = avgTxUsd >= 40_000 ? -15 : avgTxUsd >= 20_000 ? -7 : 0;

        const botScore = Math.max(0, Math.min(100, Math.round(
            frequencyScore + smallTradeScore + concentrationScore
            + regularityScore + churnScore + sizePenalty
        )));

        return { botScore, isLikelyBot: botScore >= 60 };
    }

    /**
     * Classify wallet behavior from transaction patterns.
     */
    private classifyWalletBehavior(
        transactions: TransactionEntity[]
    ): WhaleEntity['behaviorTag'] {
        if (transactions.length < 3) {
            return 'mixed';
        }

        let buyVolume = 0;
        let sellVolume = 0;
        let buyCount = 0;
        let sellCount = 0;
        const tokensBought = new Set<string>();
        const tokensSold = new Set<string>();

        for (const tx of transactions) {
            if (tx.type === 'BUY') {
                buyVolume += tx.amountUsd;
                buyCount++;
                if (tx.tokenMint) tokensBought.add(tx.tokenMint);
                if (tx.toToken?.mint) tokensBought.add(tx.toToken.mint);
            } else if (tx.type === 'SELL') {
                sellVolume += tx.amountUsd;
                sellCount++;
                if (tx.tokenMint) tokensSold.add(tx.tokenMint);
                if (tx.fromToken?.mint) tokensSold.add(tx.fromToken.mint);
            }
        }

        const totalVolume = buyVolume + sellVolume;
        if (totalVolume <= 0) {
            return 'mixed';
        }

        const buyRatio = buyVolume / totalVolume;
        const sellRatio = sellVolume / totalVolume;

        // Flipper: rapid buy+sell on same tokens with many closed round trips
        const overlapTokens = [...tokensBought].filter(t => tokensSold.has(t));
        const roundTripRatio = overlapTokens.length / Math.max(1, tokensBought.size + tokensSold.size);
        if (roundTripRatio >= 0.5 && buyCount >= 3 && sellCount >= 3) {
            return 'flipper';
        }

        // Strong accumulator
        if (buyRatio >= 0.75) {
            return 'accumulator';
        }

        // Strong distributor
        if (sellRatio >= 0.75) {
            return 'distributor';
        }

        // Diamond hands: holds positions long without selling
        if (buyCount >= 3 && sellCount <= 1) {
            return 'diamond-hands';
        }

        return 'mixed';
    }

    /**
     * Estimate realized PnL and win rate from a wallet's transaction history.
     * Lightweight version using FIFO matching on SOL-paired swap legs.
     */
    private estimateWalletPnl(transactions: TransactionEntity[]): {
        realizedPnlUsd: number;
        winRate: number;
    } {
        const ordered = [...transactions].sort(
            (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
        );

        const positions = new Map<string, { quantity: number; costUsd: number }>();
        let closedTrades = 0;
        let winningTrades = 0;
        let realizedPnlUsd = 0;

        for (const tx of ordered) {
            const fromToken = tx.fromToken;
            const toToken = tx.toToken;
            if (!fromToken || !toToken || tx.amountUsd <= 0) continue;

            const solMint = 'So11111111111111111111111111111111111111112';
            const isSolFrom = fromToken.mint === solMint || fromToken.symbol?.toUpperCase() === 'SOL';
            const isSolTo = toToken.mint === solMint || toToken.symbol?.toUpperCase() === 'SOL';

            if (isSolFrom && !isSolTo && toToken.amount > 0) {
                // BUY
                const pos = positions.get(toToken.mint) || { quantity: 0, costUsd: 0 };
                pos.quantity += toToken.amount;
                pos.costUsd += tx.amountUsd;
                positions.set(toToken.mint, pos);
            } else if (isSolTo && !isSolFrom && fromToken.amount > 0) {
                // SELL
                const pos = positions.get(fromToken.mint);
                if (!pos || pos.quantity <= 0 || pos.costUsd <= 0) continue;

                const matched = Math.min(fromToken.amount, pos.quantity);
                if (matched <= 0) continue;

                const avgCost = pos.costUsd / pos.quantity;
                const tradePnl = (tx.amountUsd * (matched / fromToken.amount)) - (avgCost * matched);

                realizedPnlUsd += tradePnl;
                closedTrades++;
                if (tradePnl > 0) winningTrades++;

                pos.quantity -= matched;
                pos.costUsd -= avgCost * matched;
                if (pos.quantity <= 0.0000001 || pos.costUsd <= 0.01) {
                    positions.delete(fromToken.mint);
                }
            }
        }

        return {
            realizedPnlUsd,
            winRate: closedTrades > 0 ? winningTrades / closedTrades : 0,
        };
    }

    private calculateWhaleScore(totalVolumeUsd: number, transactionCount: number, largestTransactionSol: number): number {
        // Volume component: logarithmic scale, caps at 50
        const volumeScore = Math.min(50, Math.log10(Math.max(totalVolumeUsd, 1)) * 8.5);

        // Activity component: rewards consistent activity but caps to avoid bot inflation
        const activityScore = Math.min(20, Math.sqrt(transactionCount) * 4);

        // Size component: rewards large individual transactions
        const sizeScore = Math.min(30, (largestTransactionSol / 100) * 15);

        return Math.round(Math.max(0, Math.min(100, volumeScore + activityScore + sizeScore)));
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
