import mongoose, { Schema, Document, Model } from 'mongoose';
import { SubscriptionEntity } from '../../../shared/types';

export interface SubscriptionDocument extends Omit<SubscriptionEntity, 'id'>, Document {}

const subscriptionSchema = new Schema<SubscriptionDocument>(
    {
        chatId: {
            type: String,
            required: true,
            unique: true,
            index: true,
        },
        isActive: {
            type: Boolean,
            default: true,
        },
        subscribedAt: {
            type: Date,
            required: true,
            default: Date.now,
        },
        unsubscribedAt: {
            type: Date,
        },
    },
    {
        timestamps: true,
        collection: 'subscriptions',
    }
);

subscriptionSchema.index({ isActive: 1 });

export const SubscriptionModel: Model<SubscriptionDocument> = mongoose.model<SubscriptionDocument>(
    'Subscription',
    subscriptionSchema
);
