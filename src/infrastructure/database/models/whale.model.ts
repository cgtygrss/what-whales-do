import mongoose, { Schema, Document, Model } from 'mongoose';
import { WhaleEntity } from '../../../shared/types';

export interface WhaleDocument extends Omit<WhaleEntity, 'id'>, Document {}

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
        botScore: {
            type: Number,
            default: undefined,
        },
        isVerifiedWhale: {
            type: Boolean,
            default: false,
        },
        behaviorTag: {
            type: String,
            enum: ['accumulator', 'distributor', 'flipper', 'diamond-hands', 'mixed'],
            default: undefined,
        },
        realizedPnlUsd: {
            type: Number,
            default: 0,
        },
        winRate: {
            type: Number,
            default: undefined,
        },
        verifiedAppearances: {
            type: Number,
            default: 0,
        },
        lastAnalyzedAt: {
            type: Date,
            default: undefined,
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
whaleSchema.index({ isVerifiedWhale: 1, score: -1 });
whaleSchema.index({ botScore: 1 });

export const WhaleModel: Model<WhaleDocument> = mongoose.model<WhaleDocument>(
    'Whale',
    whaleSchema
);
