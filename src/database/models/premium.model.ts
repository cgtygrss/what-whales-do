import mongoose, { Schema, Document, Model } from 'mongoose';

export type PremiumStatus = 'pending' | 'active' | 'rejected' | 'cancelled';

export interface PremiumSubscriptionDocument extends Document {
    chatId: string;
    userId?: string;
    status: PremiumStatus;
    txHash?: string;
    expiresAt?: Date;
    createdAt: Date;
}

const premiumSchema = new Schema<PremiumSubscriptionDocument>(
    {
        chatId: { type: String, required: true, index: true },
        userId: { type: String, default: null },
        status: { type: String, enum: ['pending', 'active', 'rejected', 'cancelled'], default: 'pending' },
        txHash: { type: String, default: null },
        expiresAt: { type: Date, default: null },
    },
    {
        timestamps: { createdAt: true, updatedAt: false },
        collection: 'premium_subscriptions',
    }
);

export const PremiumSubscriptionModel: Model<PremiumSubscriptionDocument> = mongoose.model<PremiumSubscriptionDocument>(
    'PremiumSubscription',
    premiumSchema
);

export default PremiumSubscriptionModel;
