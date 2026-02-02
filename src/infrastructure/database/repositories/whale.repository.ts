/**
 * Whale Repository Implementation
 * Implements IWhaleRepository interface using MongoDB
 */

import { IWhaleRepository } from '../../../core/interfaces';
import { WhaleEntity } from '../../../shared/types';
import { WhaleModel, WhaleDocument } from '../models/whale.model';
import logger from '../../../shared/utils/logger';

export class MongoWhaleRepository implements IWhaleRepository {
    /**
     * Convert document to entity
     */
    private toEntity(doc: WhaleDocument): WhaleEntity {
        return {
            id: doc._id?.toString(),
            address: doc.address,
            firstSeen: doc.firstSeen,
            lastActivity: doc.lastActivity,
            totalVolumeSol: doc.totalVolumeSol,
            totalVolumeUsd: doc.totalVolumeUsd,
            transactionCount: doc.transactionCount,
            largestTransactionSol: doc.largestTransactionSol,
            balanceSol: doc.balanceSol,
            balanceUsd: doc.balanceUsd,
            tags: doc.tags,
            score: doc.score,
            isTracked: doc.isTracked,
            notes: doc.notes,
        };
    }

    async findByAddress(address: string): Promise<WhaleEntity | null> {
        const doc = await WhaleModel.findOne({ address });
        return doc ? this.toEntity(doc) : null;
    }

    async findAll(tracked?: boolean): Promise<WhaleEntity[]> {
        const query = tracked !== undefined ? { isTracked: tracked } : {};
        const docs = await WhaleModel.find(query).sort({ score: -1 });
        return docs.map(doc => this.toEntity(doc));
    }

    async getTopWhales(limit: number = 10): Promise<WhaleEntity[]> {
        const docs = await WhaleModel.find({ isTracked: true })
            .sort({ score: -1 })
            .limit(limit);
        return docs.map(doc => this.toEntity(doc));
    }

    async getRecentlyActive(since: Date): Promise<WhaleEntity[]> {
        const docs = await WhaleModel.find({
            lastActivity: { $gte: since },
            isTracked: true,
        }).sort({ lastActivity: -1 });
        return docs.map(doc => this.toEntity(doc));
    }

    async save(whale: WhaleEntity): Promise<WhaleEntity> {
        const existing = await WhaleModel.findOne({ address: whale.address });

        if (existing) {
            // Update existing
            Object.assign(existing, {
                lastActivity: whale.lastActivity,
                totalVolumeSol: whale.totalVolumeSol,
                totalVolumeUsd: whale.totalVolumeUsd,
                transactionCount: whale.transactionCount,
                largestTransactionSol: whale.largestTransactionSol,
                balanceSol: whale.balanceSol,
                balanceUsd: whale.balanceUsd,
                tags: whale.tags,
                score: whale.score,
                isTracked: whale.isTracked,
                notes: whale.notes,
            });
            await existing.save();
            logger.debug(`Updated whale ${whale.address}`);
            return this.toEntity(existing);
        }

        // Create new
        const doc = new WhaleModel({
            address: whale.address,
            firstSeen: whale.firstSeen,
            lastActivity: whale.lastActivity,
            totalVolumeSol: whale.totalVolumeSol,
            totalVolumeUsd: whale.totalVolumeUsd,
            transactionCount: whale.transactionCount,
            largestTransactionSol: whale.largestTransactionSol,
            balanceSol: whale.balanceSol,
            balanceUsd: whale.balanceUsd,
            tags: whale.tags,
            score: whale.score,
            isTracked: whale.isTracked,
            notes: whale.notes,
        });

        await doc.save();
        logger.info(`🐋 New whale saved: ${whale.address}`);
        return this.toEntity(doc);
    }

    async update(
        address: string,
        data: Partial<WhaleEntity>
    ): Promise<WhaleEntity | null> {
        const doc = await WhaleModel.findOneAndUpdate(
            { address },
            { $set: data },
            { new: true }
        );
        return doc ? this.toEntity(doc) : null;
    }

    async delete(address: string): Promise<boolean> {
        const result = await WhaleModel.deleteOne({ address });
        return result.deletedCount > 0;
    }
}
