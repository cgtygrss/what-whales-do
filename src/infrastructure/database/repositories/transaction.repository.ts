/**
 * Transaction Repository Implementation
 * Implements ITransactionRepository interface using MongoDB
 */

import { ITransactionRepository } from '../../../core/interfaces';
import { TransactionEntity } from '../../../shared/types';
import { TransactionModel, TransactionDocument } from '../models/transaction.model';
import logger from '../../../shared/utils/logger';

export class MongoTransactionRepository implements ITransactionRepository {
    /**
     * Convert document to entity
     */
    private toEntity(doc: TransactionDocument): TransactionEntity {
        return {
            id: doc._id?.toString(),
            signature: doc.signature,
            type: doc.type,
            walletAddress: doc.walletAddress,
            tokenMint: doc.tokenMint,
            tokenSymbol: doc.tokenSymbol,
            tokenName: doc.tokenName,
            amountToken: doc.amountToken,
            amountSol: doc.amountSol,
            amountUsd: doc.amountUsd,
            timestamp: doc.timestamp,
            slot: doc.slot,
            alertType: doc.alertType,
            tweeted: doc.tweeted,
            tweetId: doc.tweetId,
            telegramSent: doc.telegramSent,
            telegramMessageId: doc.telegramMessageId,
            isWhaleTransaction: doc.isWhaleTransaction,
            fromToken: (doc as any).fromToken,
            toToken: (doc as any).toToken,
        };
    }

    async findBySignature(signature: string): Promise<TransactionEntity | null> {
        const doc = await TransactionModel.findOne({ signature });
        return doc ? this.toEntity(doc) : null;
    }

    async exists(signature: string): Promise<boolean> {
        const doc = await TransactionModel.findOne({ signature }).select('_id').lean();
        return doc !== null;
    }

    async save(transaction: TransactionEntity): Promise<TransactionEntity> {
        const doc = new TransactionModel({
            signature: transaction.signature,
            type: transaction.type,
            walletAddress: transaction.walletAddress,
            tokenMint: transaction.tokenMint,
            tokenSymbol: transaction.tokenSymbol,
            tokenName: transaction.tokenName,
            amountToken: transaction.amountToken,
            amountSol: transaction.amountSol,
            amountUsd: transaction.amountUsd,
            timestamp: transaction.timestamp,
            slot: transaction.slot,
            alertType: transaction.alertType,
            tweeted: transaction.tweeted ?? false,
            tweetId: transaction.tweetId,
            telegramSent: transaction.telegramSent ?? false,
            telegramMessageId: transaction.telegramMessageId,
            isWhaleTransaction: transaction.isWhaleTransaction,
            fromToken: transaction.fromToken,
            toToken: transaction.toToken,
        });

        await doc.save();
        logger.debug(`Saved transaction ${transaction.signature}`);
        return this.toEntity(doc);
    }

    async getUntweeted(limit: number = 10): Promise<TransactionEntity[]> {
        const docs = await TransactionModel.find({
            tweeted: false,
            isWhaleTransaction: true,
        })
            .sort({ timestamp: -1 })
            .limit(limit);
        return docs.map(doc => this.toEntity(doc));
    }

    async getByWallet(
        walletAddress: string,
        limit: number = 50
    ): Promise<TransactionEntity[]> {
        const docs = await TransactionModel.find({ walletAddress })
            .sort({ timestamp: -1 })
            .limit(limit);
        return docs.map(doc => this.toEntity(doc));
    }

    async getByTimeRange(
        since: Date,
        until?: Date,
        limit: number = 5000
    ): Promise<TransactionEntity[]> {
        const query: Record<string, unknown> = {
            timestamp: { $gte: since },
        };

        if (until) {
            (query.timestamp as Record<string, unknown>).$lte = until;
        }

        const docs = await TransactionModel.find(query)
            .sort({ timestamp: -1 })
            .limit(limit);
        return docs.map(doc => this.toEntity(doc));
    }

    async getWhaleTransactions(
        since: Date,
        until?: Date
    ): Promise<TransactionEntity[]> {
        const query: Record<string, unknown> = {
            isWhaleTransaction: true,
            timestamp: { $gte: since },
        };

        if (until) {
            (query.timestamp as Record<string, unknown>).$lte = until;
        }

        const docs = await TransactionModel.find(query).sort({ timestamp: -1 });
        return docs.map(doc => this.toEntity(doc));
    }

    async getRecent(limit: number = 50): Promise<TransactionEntity[]> {
        const docs = await TransactionModel.find()
            .sort({ timestamp: -1 })
            .limit(limit);
        return docs.map(doc => this.toEntity(doc));
    }

    async markAsTweeted(
        signature: string,
        tweetId: string
    ): Promise<TransactionEntity | null> {
        const doc = await TransactionModel.findOneAndUpdate(
            { signature },
            { tweeted: true, tweetId },
            { new: true }
        );
        return doc ? this.toEntity(doc) : null;
    }

    async markAsTelegramed(
        signature: string,
        messageId: string
    ): Promise<TransactionEntity | null> {
        const doc = await TransactionModel.findOneAndUpdate(
            { signature },
            { telegramSent: true, telegramMessageId: messageId },
            { new: true }
        );
        return doc ? this.toEntity(doc) : null;
    }

    async getStats(): Promise<{
        total: number;
        whaleTransactions: number;
        tweeted: number;
    }> {
        const [total, whaleTransactions, tweeted] = await Promise.all([
            TransactionModel.countDocuments(),
            TransactionModel.countDocuments({ isWhaleTransaction: true }),
            TransactionModel.countDocuments({ tweeted: true }),
        ]);

        return { total, whaleTransactions, tweeted };
    }
}
