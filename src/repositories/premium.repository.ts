import { PremiumSubscriptionModel, PremiumSubscriptionDocument } from '../database/models/premium.model';
import logger from '../utils/logger';

export class PremiumRepository {
    async createPending(chatId: string, userId?: string, txHash?: string): Promise<PremiumSubscriptionDocument> {
        const doc = new PremiumSubscriptionModel({ chatId, userId, status: 'pending', txHash });
        await doc.save();
        logger.debug(`Created pending premium subscription for ${chatId}`);
        return doc;
    }

    async activate(subscriptionId: string, days: number): Promise<PremiumSubscriptionDocument | null> {
        const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
        return PremiumSubscriptionModel.findByIdAndUpdate(subscriptionId, { status: 'active', expiresAt }, { new: true });
    }

    async reject(subscriptionId: string): Promise<PremiumSubscriptionDocument | null> {
        return PremiumSubscriptionModel.findByIdAndUpdate(subscriptionId, { status: 'rejected' }, { new: true });
    }

    async cancel(subscriptionId: string): Promise<PremiumSubscriptionDocument | null> {
        return PremiumSubscriptionModel.findByIdAndUpdate(subscriptionId, { status: 'cancelled' }, { new: true });
    }

    async findById(id: string): Promise<PremiumSubscriptionDocument | null> {
        return PremiumSubscriptionModel.findById(id);
    }

    async getActiveForChat(chatId: string): Promise<PremiumSubscriptionDocument | null> {
        const now = new Date();
        return PremiumSubscriptionModel.findOne({ chatId, status: 'active', expiresAt: { $gt: now } }).sort({ expiresAt: -1 });
    }

    async listPending(): Promise<PremiumSubscriptionDocument[]> {
        return PremiumSubscriptionModel.find({ status: 'pending' }).sort({ createdAt: -1 });
    }
}

export const premiumRepository = new PremiumRepository();
export default premiumRepository;