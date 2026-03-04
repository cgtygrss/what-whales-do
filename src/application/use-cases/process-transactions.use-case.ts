/**
 * Process Transactions Use Case
 *
 * Handles incoming webhook transactions: dedup, persist, whale upsert,
 * and alert triggering. Delegates bot detection, scoring, PnL, and
 * behavior classification to the WalletAnalyzer domain service.
 */

import {
    ITransactionRepository,
    IWhaleRepository,
    IEventBus,
    IUseCase,
} from '../../domain/ports';
import { ProcessedTransactionsResult } from '../../domain/ports/services';
import { WalletAnalyzer } from '../../domain/services/wallet-analyzer.service';
import {
    TransactionProcessedEvent,
    AlertTriggeredEvent,
    WhaleDetectedEvent,
    NewWhaleRegisteredEvent,
    WhaleActivityEvent,
} from '../../domain/events';
import { Transaction } from '../../domain/entities/transaction.entity';
import {
    ParsedTransactionDTO,
    AppConfig,
    AlertType,
    WhaleEntity,
    AlertQualityMetadata,
    TransactionEntity,
} from '../../shared/types';
import logger from '../../shared/utils/logger';

interface ProcessTransactionsInput {
    transactions: ParsedTransactionDTO[];
    /** When false, skips alerts (no subscribers to receive them) */
    hasSubscribers?: boolean;
}

export class ProcessTransactionsUseCase
    implements IUseCase<ProcessTransactionsInput, ProcessedTransactionsResult>
{
    private processedSignatures = new Set<string>();
    private readonly MAX_PROCESSED_CACHE = 50_000;

    // Per-batch caches (cleared after each execute())
    private batchWalletTxCache = new Map<string, TransactionEntity[]>();
    private batchWhaleCache = new Map<string, WhaleEntity | null>();

    constructor(
        private readonly transactionRepository: ITransactionRepository,
        private readonly eventBus: IEventBus,
        private readonly config: Pick<
            AppConfig,
            'alertThresholdUsd' | 'whaleThresholdUsd' | 'minAlertQualityScore' | 'dbSaveThresholdUsd'
        >,
        private readonly walletAnalyzer: WalletAnalyzer,
        private readonly whaleRepository?: IWhaleRepository,
    ) {
        logger.info('ProcessTransactionsUseCase initialized');
    }

    async execute(input: ProcessTransactionsInput): Promise<ProcessedTransactionsResult> {
        const { transactions, hasSubscribers = true } = input;
        const whaleTransactions: ParsedTransactionDTO[] = [];
        const newWhales = new Set<string>();
        let totalProcessed = 0;

        if (!hasSubscribers) {
            logger.debug(`💤 No subscribers — saving ${transactions.length} tx(s) to DB only`);
            for (const tx of transactions) {
                if (this.processedSignatures.has(tx.signature)) continue;
                if (tx.amountUsd < this.config.dbSaveThresholdUsd) continue;

                const exists = await this.transactionRepository.exists(tx.signature);
                if (exists) { this.processedSignatures.add(tx.signature); continue; }
                this.processedSignatures.add(tx.signature);

                const entity = new Transaction({
                    signature: tx.signature, type: tx.type,
                    walletAddress: tx.walletAddress, tokenMint: tx.tokenMint,
                    tokenSymbol: tx.tokenSymbol, tokenName: tx.tokenName,
                    amountToken: tx.amountToken, amountSol: tx.amountSol,
                    amountUsd: tx.amountUsd, timestamp: tx.timestamp,
                    slot: tx.slot, fromToken: tx.fromToken, toToken: tx.toToken,
                    alertType: undefined, tweeted: false, telegramSent: false,
                    isWhaleTransaction: false,
                });
                await this.transactionRepository.save(entity.toEntity());
                totalProcessed++;
            }
            this.cleanupCaches();
            return { whaleTransactions, newWhales: Array.from(newWhales), totalProcessed };
        }

        for (const tx of transactions) {
            const result = await this.processTransaction(tx);
            if (result.processed) totalProcessed++;
            if (result.isAlert) whaleTransactions.push(tx);
            if (result.newWhaleAddress) newWhales.add(result.newWhaleAddress);
        }

        this.batchWalletTxCache.clear();
        this.batchWhaleCache.clear();
        this.cleanupCaches();

        return { whaleTransactions, newWhales: Array.from(newWhales), totalProcessed };
    }

    // ─── Single Transaction Processing ──────────────────────────

    private async processTransaction(tx: ParsedTransactionDTO): Promise<{
        processed: boolean; isAlert: boolean; newWhaleAddress?: string;
    }> {
        if (this.processedSignatures.has(tx.signature)) {
            return { processed: false, isAlert: false };
        }

        const exists = await this.transactionRepository.exists(tx.signature);
        if (exists) { this.processedSignatures.add(tx.signature); return { processed: false, isAlert: false }; }
        if (tx.amountUsd < this.config.dbSaveThresholdUsd) return { processed: false, isAlert: false };

        let alertType: AlertType | undefined;
        let isWhaleTransaction = false;

        if (tx.amountUsd >= this.config.whaleThresholdUsd) {
            alertType = 'WHALE'; isWhaleTransaction = true;
        } else if (tx.amountUsd >= this.config.alertThresholdUsd) {
            alertType = 'HIGH_VALUE';
        }

        const alertMetadata = alertType ? await this.buildAlertMetadata(tx, alertType) : undefined;

        const entity = new Transaction({
            signature: tx.signature, type: tx.type,
            walletAddress: tx.walletAddress, tokenMint: tx.tokenMint,
            tokenSymbol: tx.tokenSymbol, tokenName: tx.tokenName,
            amountToken: tx.amountToken, amountSol: tx.amountSol,
            amountUsd: tx.amountUsd, timestamp: tx.timestamp,
            slot: tx.slot, fromToken: tx.fromToken, toToken: tx.toToken,
            alertType, alertMetadata, tweeted: false, telegramSent: false,
            isWhaleTransaction,
        });

        try {
            await this.transactionRepository.save(entity.toEntity());
            this.processedSignatures.add(tx.signature);
        } catch (error) {
            logger.error(`Failed to save transaction ${tx.signature}:`, error);
            return { processed: false, isAlert: false };
        }

        let newWhaleAddress: string | undefined;
        if (isWhaleTransaction) {
            newWhaleAddress = await this.upsertWhaleFromTransaction(tx);
        }

        this.eventBus.publish(new TransactionProcessedEvent({
            transaction: tx, isWhale: isWhaleTransaction, alertType,
        }));

        const shouldTriggerAlert =
            !!alertType && !!alertMetadata
            && alertMetadata.confidenceScore >= this.config.minAlertQualityScore;

        if (shouldTriggerAlert) {
            tx.alertMetadata = alertMetadata;
            this.eventBus.publish(new AlertTriggeredEvent({ transaction: tx, alertType: alertType! }));
            logger.info(
                `${alertType === 'WHALE' ? '🐋 Whale' : '💰 Large'} transaction: ${tx.type} ${tx.amountSol.toFixed(2)} SOL ($${tx.amountUsd.toFixed(2)}) by ${tx.walletAddress.slice(0, 8)}... [quality=${alertMetadata!.confidenceScore}]`,
            );
        } else if (alertType && alertMetadata) {
            logger.debug(`⏭️ Alert skipped (${alertMetadata.confidenceScore} < ${this.config.minAlertQualityScore}) for ${tx.signature}`);
        }

        return { processed: true, isAlert: !!shouldTriggerAlert, newWhaleAddress };
    }

    // ─── Batch-Cached Lookups ───────────────────────────────────

    private async getWalletTxsCached(address: string, limit: number): Promise<TransactionEntity[]> {
        const key = `${address}:${limit}`;
        const cached = this.batchWalletTxCache.get(key);
        if (cached) return cached;
        const txs = await this.transactionRepository.getByWallet(address, limit);
        this.batchWalletTxCache.set(key, txs);
        return txs;
    }

    private async getWhaleCached(address: string): Promise<WhaleEntity | null> {
        if (this.batchWhaleCache.has(address)) return this.batchWhaleCache.get(address)!;
        const whale = this.whaleRepository ? await this.whaleRepository.findByAddress(address) : null;
        this.batchWhaleCache.set(address, whale);
        return whale;
    }

    // ─── Alert Metadata ─────────────────────────────────────────

    private async buildAlertMetadata(
        tx: ParsedTransactionDTO,
        alertType: AlertType,
    ): Promise<AlertQualityMetadata> {
        const reasons: string[] = [];
        const threshold = alertType === 'WHALE' ? this.config.whaleThresholdUsd : this.config.alertThresholdUsd;
        const sizeMultiple = threshold > 0 ? tx.amountUsd / threshold : 1;
        const sizeScore = Math.min(40, sizeMultiple * 20);
        if (sizeMultiple >= 1) reasons.push(`Size ${sizeMultiple.toFixed(1)}x over ${alertType === 'WHALE' ? 'whale' : 'alert'} threshold`);

        const recentTxs = await this.getWalletTxsCached(tx.walletAddress, 20);
        const since24h = Date.now() - 86_400_000;
        const recent24h = recentTxs.filter((t) => t.timestamp.getTime() >= since24h);
        const wallet24hTxCount = recent24h.length;
        const wallet24hVolumeUsd = recent24h.reduce((s, t) => s + t.amountUsd, 0);
        const activityScore = Math.min(20, wallet24hTxCount * 4);
        if (wallet24hTxCount > 0) reasons.push(`Wallet has ${wallet24hTxCount} large tx in last 24h`);

        let whaleReputationScore = 0;
        let walletWhaleScore: number | undefined;

        if (this.whaleRepository) {
            const whale = await this.getWhaleCached(tx.walletAddress);
            if (whale) {
                walletWhaleScore = whale.score;
                whaleReputationScore = Math.min(30, (whale.score / 100) * 30);
                reasons.push(`Known whale wallet (score ${whale.score})`);
                if (whale.isVerifiedWhale) { whaleReputationScore += 10; reasons.push('Verified non-bot whale'); }
                if (whale.realizedPnlUsd && whale.realizedPnlUsd > 10_000) {
                    whaleReputationScore += 5;
                    reasons.push(`Profitable whale (+${Math.round(whale.realizedPnlUsd).toLocaleString('en-US')} USD realized)`);
                }
                if (whale.botScore !== undefined && whale.botScore >= 60) {
                    whaleReputationScore = Math.max(0, whaleReputationScore - 15);
                    reasons.push(`Likely bot (bot score ${whale.botScore})`);
                }
                if (whale.verifiedAppearances && whale.verifiedAppearances >= 3) {
                    whaleReputationScore += 5;
                    reasons.push(`Repeat whale (${whale.verifiedAppearances} verified appearances)`);
                }
                if (whale.behaviorTag) reasons.push(`Behavior: ${whale.behaviorTag}`);
            }
        }

        const tierScore = alertType === 'WHALE' ? 20 : 10;
        const confidenceScore = Math.max(0, Math.min(100, Math.round(tierScore + sizeScore + activityScore + whaleReputationScore)));
        if (reasons.length === 0) reasons.push('Large notional transaction detected');

        return { confidenceScore, reasons, wallet24hTxCount, wallet24hVolumeUsd, walletWhaleScore };
    }

    // ─── Whale Upsert (delegates to WalletAnalyzer) ─────────────

    private async upsertWhaleFromTransaction(tx: ParsedTransactionDTO): Promise<string | undefined> {
        if (!this.whaleRepository) return undefined;

        try {
            const recentTxs = await this.getWalletTxsCached(tx.walletAddress, 30);
            const botAnalysis = this.walletAnalyzer.analyzeBotLikelihood(recentTxs);
            const behaviorTag = this.walletAnalyzer.classifyBehavior(recentTxs);
            const pnlAnalysis = this.walletAnalyzer.estimatePnl(recentTxs);

            const existing = await this.getWhaleCached(tx.walletAddress);

            if (existing) {
                const isNowVerified = !botAnalysis.isLikelyBot && tx.amountUsd >= this.config.whaleThresholdUsd;
                const tags = new Set(existing.tags);
                tags.add('auto-detected');
                if (isNowVerified) { tags.add('verified-whale'); tags.delete('unverified'); }
                if (botAnalysis.isLikelyBot) { tags.add('likely-bot'); } else { tags.delete('likely-bot'); tags.add('human-likely'); }
                if (pnlAnalysis.realizedPnlUsd > 50_000) tags.add('high-profit');
                if (behaviorTag) tags.add(behaviorTag);

                const updated: WhaleEntity = {
                    ...existing,
                    lastActivity: tx.timestamp,
                    totalVolumeSol: existing.totalVolumeSol + tx.amountSol,
                    totalVolumeUsd: existing.totalVolumeUsd + tx.amountUsd,
                    transactionCount: existing.transactionCount + 1,
                    largestTransactionSol: Math.max(existing.largestTransactionSol, tx.amountSol),
                    score: this.walletAnalyzer.calculateSimpleWhaleScore(
                        existing.totalVolumeUsd + tx.amountUsd,
                        existing.transactionCount + 1,
                        Math.max(existing.largestTransactionSol, tx.amountSol),
                    ),
                    isTracked: true,
                    botScore: botAnalysis.botScore,
                    isVerifiedWhale: existing.isVerifiedWhale || isNowVerified,
                    behaviorTag,
                    realizedPnlUsd: pnlAnalysis.realizedPnlUsd,
                    winRate: pnlAnalysis.winRate,
                    verifiedAppearances: (existing.verifiedAppearances ?? 0) + (isNowVerified ? 1 : 0),
                    lastAnalyzedAt: new Date(),
                    tags: Array.from(tags),
                };

                const saved = await this.whaleRepository.save(updated);
                this.batchWhaleCache.set(tx.walletAddress, saved);

                this.eventBus.publish(new WhaleDetectedEvent({ transaction: tx, walletAddress: tx.walletAddress, isNewWhale: false }));
                this.eventBus.publish(new WhaleActivityEvent({ whale: saved, transaction: tx }));

                if (isNowVerified && !existing.isVerifiedWhale) {
                    logger.info(`✅ Whale ${tx.walletAddress.slice(0, 8)}... promoted to verified (bot=${botAnalysis.botScore}, behavior=${behaviorTag})`);
                }
                return undefined;
            }

            // New whale
            const isVerified = !botAnalysis.isLikelyBot;
            const initialTags = ['auto-detected'];
            if (isVerified) { initialTags.push('verified-whale', 'human-likely'); }
            else { initialTags.push('likely-bot', 'unverified'); }
            if (behaviorTag) initialTags.push(behaviorTag);

            const whale: WhaleEntity = {
                address: tx.walletAddress,
                firstSeen: tx.timestamp, lastActivity: tx.timestamp,
                totalVolumeSol: tx.amountSol, totalVolumeUsd: tx.amountUsd,
                transactionCount: 1, largestTransactionSol: tx.amountSol,
                balanceSol: 0, balanceUsd: 0, tags: initialTags,
                score: this.walletAnalyzer.calculateSimpleWhaleScore(tx.amountUsd, 1, tx.amountSol),
                isTracked: true, notes: '',
                botScore: botAnalysis.botScore, isVerifiedWhale: isVerified,
                behaviorTag, realizedPnlUsd: pnlAnalysis.realizedPnlUsd,
                winRate: pnlAnalysis.winRate,
                verifiedAppearances: isVerified ? 1 : 0, lastAnalyzedAt: new Date(),
            };

            const saved = await this.whaleRepository.save(whale);
            this.batchWhaleCache.set(tx.walletAddress, saved);

            this.eventBus.publish(new WhaleDetectedEvent({ transaction: tx, walletAddress: tx.walletAddress, isNewWhale: true }));
            this.eventBus.publish(new NewWhaleRegisteredEvent({ whale: saved }));
            this.eventBus.publish(new WhaleActivityEvent({ whale: saved, transaction: tx }));

            const label = isVerified ? '✅ verified' : '🤖 unverified (likely bot)';
            logger.info(`🐋 Registered whale ${tx.walletAddress.slice(0, 8)}... [${label}, bot=${botAnalysis.botScore}, behavior=${behaviorTag}]`);
            return tx.walletAddress;
        } catch (error) {
            logger.error(`Failed to upsert whale ${tx.walletAddress}:`, error);
            return undefined;
        }
    }

    // ─── Helpers ─────────────────────────────────────────────────

    private cleanupCaches(): void {
        if (this.processedSignatures.size > this.MAX_PROCESSED_CACHE) {
            const arr = Array.from(this.processedSignatures);
            this.processedSignatures = new Set(arr.slice(-this.MAX_PROCESSED_CACHE / 2));
        }
    }

    isLargeTransaction(tx: ParsedTransactionDTO): boolean {
        return tx.amountUsd >= this.config.alertThresholdUsd;
    }
}
