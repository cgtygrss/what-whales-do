/**
 * Subscription Repository Implementation
 */

import { ISubscriptionRepository } from '../../../core/interfaces';
import { SubscriptionEntity } from '../../../shared/types';
import { SubscriptionModel, SubscriptionDocument } from '../models/subscription.model';
import logger from '../../../shared/utils/logger';

export class MongoSubscriptionRepository implements ISubscriptionRepository {
    private toEntity(doc: SubscriptionDocument): SubscriptionEntity {
        return {
            id: doc._id?.toString(),
            chatId: doc.chatId,
            isActive: doc.isActive,
            subscribedAt: doc.subscribedAt,
            unsubscribedAt: doc.unsubscribedAt,
        };
    }

    async findByChatId(chatId: string): Promise<SubscriptionEntity | null> {
        const doc = await SubscriptionModel.findOne({ chatId });
        return doc ? this.toEntity(doc) : null;
    }

    async findAllActive(): Promise<SubscriptionEntity[]> {
        const docs = await SubscriptionModel.find({ isActive: true });
        return docs.map(doc => this.toEntity(doc));
    }

    async subscribe(chatId: string): Promise<SubscriptionEntity> {
        const existing = await SubscriptionModel.findOne({ chatId });

        if (existing) {
            existing.isActive = true;
            existing.unsubscribedAt = undefined;
            await existing.save();
            logger.info(`Chat ${chatId} resubscribed`);
            return this.toEntity(existing);
        }

        const doc = new SubscriptionModel({
            chatId,
            isActive: true,
            subscribedAt: new Date(),
        });

        await doc.save();
        logger.info(`Chat ${chatId} subscribed`);
        return this.toEntity(doc);
    }

    async unsubscribe(chatId: string): Promise<boolean> {
        const result = await SubscriptionModel.findOneAndUpdate(
            { chatId },
            { isActive: false, unsubscribedAt: new Date() }
        );
        
        if (result) {
            logger.info(`Chat ${chatId} unsubscribed`);
            return true;
        }
        return false;
    }

    async isSubscribed(chatId: string): Promise<boolean> {
        const count = await SubscriptionModel.countDocuments({
            chatId,
            isActive: true,
        });
        return count > 0;
    }
}
