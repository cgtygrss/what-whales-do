import mongoose, { Schema, Document, Model } from 'mongoose';

export interface SubscriptionDocument extends Document {
    chatId: string;
    enabled: boolean;
    createdAt: Date;
}

const subscriptionSchema = new Schema<SubscriptionDocument>(
    {
        chatId: { type: String, required: true, unique: true, index: true },
        enabled: { type: Boolean, default: true },
    },
    {
        timestamps: { createdAt: true, updatedAt: false },
        collection: 'subscriptions',
    }
);

export const SubscriptionModel: Model<SubscriptionDocument> = mongoose.model<SubscriptionDocument>(
    'Subscription',
    subscriptionSchema
);

export default SubscriptionModel;