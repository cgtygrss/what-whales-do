import mongoose, { Schema, Document, Model } from 'mongoose';
import { WhaleData } from '../../types';

export interface WhaleDocument extends WhaleData, Document { }

const whaleSchema = new Schema<WhaleDocument>(
    {
        address: {
            type: String,
            required: true,
            unique: true,
            index: true,
        },
        firstSeen: {
            type: Date,
            required: true,
            default: Date.now,
        },
        lastActivity: {
            type: Date,
            required: true,
            default: Date.now,
        },
        totalVolumeSol: {
            type: Number,
            required: true,
            default: 0,
        },
        totalVolumeUsd: {
            type: Number,
            required: true,
            default: 0,
        },
        transactionCount: {
            type: Number,
            required: true,
            default: 0,
        },
        largestTransactionSol: {
            type: Number,
            required: true,
            default: 0,
        },
        balanceSol: {
            type: Number,
            required: true,
            default: 0,
        },
        balanceUsd: {
            type: Number,
            required: true,
            default: 0,
        },
        tags: {
            type: [String],
            default: [],
        },
        score: {
            type: Number,
            required: true,
            default: 0,
        },
        isTracked: {
            type: Boolean,
            default: true,
        },
        notes: {
            type: String,
            default: '',
        },
    },
    {
        timestamps: true,
        collection: 'whales',
    }
);

// Indexes for efficient queries
whaleSchema.index({ score: -1 });
whaleSchema.index({ lastActivity: -1 });
whaleSchema.index({ totalVolumeSol: -1 });
whaleSchema.index({ isTracked: 1 });

// Virtual for calculating activity rating
whaleSchema.virtual('activityRating').get(function () {
    const daysSinceLastActivity = (Date.now() - this.lastActivity.getTime()) / (1000 * 60 * 60 * 24);
    if (daysSinceLastActivity < 1) return 'very_active';
    if (daysSinceLastActivity < 7) return 'active';
    if (daysSinceLastActivity < 30) return 'moderate';
    return 'inactive';
});

export const WhaleModel: Model<WhaleDocument> = mongoose.model<WhaleDocument>('Whale', whaleSchema);

export default WhaleModel;
