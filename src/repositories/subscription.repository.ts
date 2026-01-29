import { SubscriptionModel, SubscriptionDocument } from '../database/models/subscription.model';
import logger from '../utils/logger';

export class SubscriptionRepository {
    async subscribe(chatId: string): Promise<SubscriptionDocument> {
        const existing = await SubscriptionModel.findOne({ chatId });
        if (existing) {
            if (!existing.enabled) {
                existing.enabled = true;
                await existing.save();
            }
            return existing;
        }

        const doc = new SubscriptionModel({ chatId, enabled: true });
        await doc.save();
        logger.debug(`Subscribed chat ${chatId}`);
        return doc;
    }

    async unsubscribe(chatId: string): Promise<boolean> {
        const result = await SubscriptionModel.findOneAndDelete({ chatId });
        if (result) {
            logger.debug(`Unsubscribed chat ${chatId}`);
            return true;
        }
        return false;
    }

    async isSubscribed(chatId: string): Promise<boolean> {
        const count = await SubscriptionModel.countDocuments({ chatId });
        return count > 0;
    }

    async list(): Promise<SubscriptionDocument[]> {
        return SubscriptionModel.find().sort({ createdAt: -1 });
    }

    async getAllChatIds(): Promise<string[]> {
        const docs = await SubscriptionModel.find({ enabled: true }).select('chatId -_id');
        return docs.map(d => d.chatId);
    }
}

export const subscriptionRepository = new SubscriptionRepository();
export default subscriptionRepository;