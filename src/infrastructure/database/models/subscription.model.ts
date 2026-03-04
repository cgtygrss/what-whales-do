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
        plan: {
            type: String,
            enum: ['STANDARD'],
            default: 'STANDARD',
        },
        isPaid: {
            type: Boolean,
            default: false,
        },
        subscribedAt: {
            type: Date,
            required: true,
            default: Date.now,
        },
        unsubscribedAt: {
            type: Date,
        },
        trialEndsAt: {
            type: Date,
        },
        paidUntil: {
            type: Date,
        },
        lastPaymentAt: {
            type: Date,
        },
        alertPreferences: {
            minAlertUsd: {
                type: Number,
                default: 5000,
            },
            minConfidenceScore: {
                type: Number,
                default: 60,
            },
            allowedAlertTypes: {
                type: [String],
                default: ['WHALE', 'HIGH_VALUE'],
            },
            allowedTransactionTypes: {
                type: [String],
                default: ['BUY', 'SELL', 'SWAP'],
            },
        },
    },
    {
        timestamps: true,
        collection: 'subscriptions',
    }
);

subscriptionSchema.index({ isActive: 1 });
subscriptionSchema.index({ isActive: 1, isPaid: 1, paidUntil: 1, trialEndsAt: 1 });

export const SubscriptionModel: Model<SubscriptionDocument> = mongoose.model<SubscriptionDocument>(
    'Subscription',
    subscriptionSchema
);
