import mongoose, { Schema, Document, Model } from 'mongoose';
import { TransactionEntity } from '../../../shared/types';

export interface TransactionDocument extends Omit<TransactionEntity, 'id'>, Document {}

const transactionSchema = new Schema<TransactionDocument>(
    {
        signature: {
            type: String,
            required: true,
            unique: true,
            index: true,
        },
        type: {
            type: String,
            required: true,
            enum: ['BUY', 'SELL', 'SWAP'],
        },
        walletAddress: {
            type: String,
            required: true,
            index: true,
        },
        tokenMint: {
            type: String,
        },
        tokenSymbol: {
            type: String,
        },
        tokenName: {
            type: String,
        },
        amountToken: {
            type: Number,
        },
        fromToken: {
            type: Schema.Types.Mixed,
        },
        toToken: {
            type: Schema.Types.Mixed,
        },
        amountSol: {
            type: Number,
            required: true,
        },
        amountUsd: {
            type: Number,
            required: true,
        },
        timestamp: {
            type: Date,
            required: true,
            index: true,
        },
        slot: {
            type: Number,
            required: true,
        },
        alertType: {
            type: String,
            enum: ['WHALE', 'HIGH_VALUE'],
        },
        alertMetadata: {
            confidenceScore: {
                type: Number,
            },
            reasons: {
                type: [String],
            },
            wallet24hTxCount: {
                type: Number,
            },
            wallet24hVolumeUsd: {
                type: Number,
            },
            walletWhaleScore: {
                type: Number,
            },
        },
        tweeted: {
            type: Boolean,
            default: false,
        },
        tweetId: {
            type: String,
        },
        telegramSent: {
            type: Boolean,
            default: false,
        },
        telegramMessageId: {
            type: String,
        },
        isWhaleTransaction: {
            type: Boolean,
            default: false,
            index: true,
        },
    },
    {
        timestamps: true,
        collection: 'transactions',
    }
);

// Compound indexes
transactionSchema.index({ timestamp: -1, isWhaleTransaction: 1 });
transactionSchema.index({ walletAddress: 1, timestamp: -1 });
transactionSchema.index({ tweeted: 1, isWhaleTransaction: 1 });
transactionSchema.index({ type: 1, timestamp: -1 });

export const TransactionModel: Model<TransactionDocument> = mongoose.model<TransactionDocument>(
    'Transaction',
    transactionSchema
);
