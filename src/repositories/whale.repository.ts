import { WhaleModel, WhaleDocument } from '../database/models/whale.model';
import { ParsedTransaction } from '../types';
import logger from '../utils/logger';

/**
 * Repository for whale wallet data access
 */
export class WhaleRepository {
    /**
     * Find a whale by address
     */
    async findByAddress(address: string): Promise<WhaleDocument | null> {
        return WhaleModel.findOne({ address });
    }

    /**
     * Get all whales, optionally filtered by tracking status
     */
    async findAll(tracked?: boolean): Promise<WhaleDocument[]> {
        const query = tracked !== undefined ? { isTracked: tracked } : {};
        return WhaleModel.find(query).sort({ score: -1 });
    }

    /**
     * Get top whales by score
     */
    async getTopWhales(limit: number = 10): Promise<WhaleDocument[]> {
        return WhaleModel.find({ isTracked: true })
            .sort({ score: -1 })
            .limit(limit);
    }

    /**
     * Get recently active whales
     */
    async getRecentlyActive(since: Date): Promise<WhaleDocument[]> {
        return WhaleModel.find({
            lastActivity: { $gte: since },
            isTracked: true,
        }).sort({ lastActivity: -1 });
    }

    /**
     * Create or update a whale based on a transaction
     */
    async upsertFromTransaction(
        address: string,
        transaction: ParsedTransaction,
        isWhale: boolean,
        balanceSol?: number,
        balanceUsd?: number
    ): Promise<WhaleDocument> {
        const existingWhale = await this.findByAddress(address);

        if (existingWhale) {
            // Update existing whale
            existingWhale.lastActivity = transaction.timestamp;
            existingWhale.totalVolumeSol += transaction.amountSol;
            existingWhale.totalVolumeUsd += transaction.amountUsd;
            existingWhale.transactionCount += 1;

            if (balanceSol !== undefined) existingWhale.balanceSol = balanceSol;
            if (balanceUsd !== undefined) existingWhale.balanceUsd = balanceUsd;

            if (transaction.amountSol > existingWhale.largestTransactionSol) {
                existingWhale.largestTransactionSol = transaction.amountSol;
            }

            // Recalculate score
            existingWhale.score = this.calculateScore(existingWhale);

            await existingWhale.save();
            logger.debug(`Updated whale ${address}, new score: ${existingWhale.score}`);
            return existingWhale;
        }

        // Create new whale
        const newWhale = new WhaleModel({
            address,
            firstSeen: transaction.timestamp,
            lastActivity: transaction.timestamp,
            totalVolumeSol: transaction.amountSol,
            totalVolumeUsd: transaction.amountUsd,
            transactionCount: 1,
            largestTransactionSol: transaction.amountSol,
            balanceSol: balanceSol || 0,
            balanceUsd: balanceUsd || 0,
            tags: [],
            score: isWhale ? 100 : 50, // Initial score based on first transaction
            isTracked: true,
        });

        await newWhale.save();
        logger.info(`🐋 New whale detected and saved: ${address}`);
        return newWhale;
    }

    /**
     * Calculate whale score based on activity and balance
     */
    private calculateScore(whale: WhaleDocument): number {
        let score = 0;

        // Volume score (0-30 points)
        if (whale.totalVolumeSol >= 10000) score += 30;
        else if (whale.totalVolumeSol >= 1000) score += 20;
        else if (whale.totalVolumeSol >= 100) score += 10;
        else score += 5;

        // Transaction frequency score (0-20 points)
        if (whale.transactionCount >= 100) score += 20;
        else if (whale.transactionCount >= 50) score += 15;
        else if (whale.transactionCount >= 10) score += 10;
        else score += 5;

        // Balance score (0-30 points)
        if (whale.balanceSol >= 10000 || whale.balanceUsd >= 1000000) score += 30;
        else if (whale.balanceSol >= 1000 || whale.balanceUsd >= 100000) score += 20;
        else if (whale.balanceSol >= 100 || whale.balanceUsd >= 10000) score += 10;

        // Recent activity score (0-20 points)
        const daysSinceLastActivity = (Date.now() - whale.lastActivity.getTime()) / (1000 * 60 * 60 * 24);
        if (daysSinceLastActivity < 1) score += 20;
        else if (daysSinceLastActivity < 7) score += 10;
        else if (daysSinceLastActivity < 30) score += 5;

        return Math.min(100, score);
    }

    /**
     * Add a tag to a whale
     */
    async addTag(address: string, tag: string): Promise<WhaleDocument | null> {
        return WhaleModel.findOneAndUpdate(
            { address },
            { $addToSet: { tags: tag } },
            { new: true }
        );
    }

    /**
     * Remove a tag from a whale
     */
    async removeTag(address: string, tag: string): Promise<WhaleDocument | null> {
        return WhaleModel.findOneAndUpdate(
            { address },
            { $pull: { tags: tag } },
            { new: true }
        );
    }

    /**
     * Set tracking status for a whale
     */
    async setTracking(address: string, isTracked: boolean): Promise<WhaleDocument | null> {
        return WhaleModel.findOneAndUpdate(
            { address },
            { isTracked },
            { new: true }
        );
    }

    /**
     * Get whale count
     */
    async getCount(): Promise<number> {
        return WhaleModel.countDocuments();
    }

    /**
     * Get whales by addresses
     */
    async findByAddresses(addresses: string[]): Promise<WhaleDocument[]> {
        return WhaleModel.find({ address: { $in: addresses } });
    }

    /**
     * Delete a whale by address
     */
    async deleteByAddress(address: string): Promise<boolean> {
        const result = await WhaleModel.deleteOne({ address });
        return result.deletedCount > 0;
    }
}

export const whaleRepository = new WhaleRepository();
export default whaleRepository;
