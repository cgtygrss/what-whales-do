import { TransactionModel, TransactionDocument } from '../database/models/transaction.model';
import { ParsedTransaction } from '../types';
import logger from '../utils/logger';

/**
 * Repository for transaction data access
 */
export class TransactionRepository {
    /**
     * Find a transaction by signature
     */
    async findBySignature(signature: string): Promise<TransactionDocument | null> {
        return TransactionModel.findOne({ signature });
    }

    /**
     * Check if a transaction exists
     */
    async exists(signature: string): Promise<boolean> {
        const count = await TransactionModel.countDocuments({ signature });
        return count > 0;
    }

    /**
     * Save a new transaction
     */
    async save(transaction: ParsedTransaction, isWhale: boolean): Promise<TransactionDocument> {
        const doc = new TransactionModel({
            signature: transaction.signature,
            type: transaction.type,
            walletAddress: transaction.walletAddress,
            tokenMint: transaction.tokenMint,
            tokenSymbol: transaction.tokenSymbol,
            amountSol: transaction.amountSol,
            amountUsd: transaction.amountUsd,
            timestamp: transaction.timestamp,
            tweeted: false,
            isWhaleTransaction: isWhale,
            alertType: transaction.alertType,
        });

        await doc.save();
        logger.debug(`Saved transaction ${transaction.signature}`);
        return doc;
    }

    /**
     * Get transactions that haven't been tweeted yet
     */
    async getUntweeted(limit: number = 10): Promise<TransactionDocument[]> {
        return TransactionModel.find({
            tweeted: false,
            isWhaleTransaction: true,
        })
            .sort({ timestamp: -1 })
            .limit(limit);
    }

    /**
     * Mark a transaction as tweeted
     */
    async markAsTweeted(signature: string, tweetId: string): Promise<TransactionDocument | null> {
        return TransactionModel.findOneAndUpdate(
            { signature },
            { tweeted: true, tweetId },
            { new: true }
        );
    }

    /**
     * Mark a transaction as telegramed
     */
    async markAsTelegramed(signature: string, messageId: string): Promise<TransactionDocument | null> {
        return TransactionModel.findOneAndUpdate(
            { signature },
            { telegramSent: true, telegramMessageId: messageId },
            { new: true }
        );
    }

    /**
     * Get recent transactions by wallet
     */
    async getByWallet(
        walletAddress: string,
        limit: number = 50
    ): Promise<TransactionDocument[]> {
        return TransactionModel.find({ walletAddress })
            .sort({ timestamp: -1 })
            .limit(limit);
    }

    /**
     * Get whale transactions within a time range
     */
    async getWhaleTransactions(
        since: Date,
        until?: Date
    ): Promise<TransactionDocument[]> {
        const query: Record<string, unknown> = {
            isWhaleTransaction: true,
            timestamp: { $gte: since },
        };

        if (until) {
            (query.timestamp as Record<string, Date>).$lte = until;
        }

        return TransactionModel.find(query).sort({ timestamp: -1 });
    }

    /**
     * Get transaction statistics
     */
    async getStats(): Promise<{
        total: number;
        whaleTransactions: number;
        tweeted: number;
        byType: { type: string; count: number }[];
    }> {
        const [total, whaleTransactions, tweeted, byType] = await Promise.all([
            TransactionModel.countDocuments(),
            TransactionModel.countDocuments({ isWhaleTransaction: true }),
            TransactionModel.countDocuments({ tweeted: true }),
            TransactionModel.aggregate([
                { $group: { _id: '$type', count: { $sum: 1 } } },
                { $project: { type: '$_id', count: 1, _id: 0 } },
            ]),
        ]);

        return { total, whaleTransactions, tweeted, byType };
    }

    /**
     * Get recent transactions
     */
    async getRecent(limit: number = 100): Promise<TransactionDocument[]> {
        return TransactionModel.find().sort({ timestamp: -1 }).limit(limit);
    }

    /**
     * Delete old transactions
     */
    async deleteOlderThan(date: Date): Promise<number> {
        const result = await TransactionModel.deleteMany({
            timestamp: { $lt: date },
        });
        return result.deletedCount;
    }

    /**
     * Get the most recent transaction timestamp
     */
    async getLatestTimestamp(): Promise<Date | null> {
        const latest = await TransactionModel.findOne().sort({ timestamp: -1 });
        return latest?.timestamp || null;
    }
}

export const transactionRepository = new TransactionRepository();
export default transactionRepository;
