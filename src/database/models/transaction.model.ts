import mongoose, { Schema, Document, Model } from 'mongoose';
import { TransactionData } from '../../types';

export interface TransactionDocument extends TransactionData, Document { }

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
            default: null,
        },
        tokenSymbol: {
            type: String,
            default: null,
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
        tweeted: {
            type: Boolean,
            default: false,
        },
        tweetId: {
            type: String,
            default: null,
        },
        telegramSent: {
            type: Boolean,
            default: false,
        },
        telegramMessageId: {
            type: String,
            default: null,
        },
        isWhaleTransaction: {
            type: Boolean,
            default: false,
            index: true,
        },
        alertType: {
            type: String,
            enum: ['WHALE', 'HIGH_VALUE'],
            default: null,
            index: true,
        },
    },
    {
        timestamps: true,
        collection: 'transactions',
    }
);

// Compound indexes for common queries
transactionSchema.index({ walletAddress: 1, timestamp: -1 });
transactionSchema.index({ isWhaleTransaction: 1, timestamp: -1 });
transactionSchema.index({ type: 1, timestamp: -1 });
transactionSchema.index({ tweeted: 1, isWhaleTransaction: 1 });

// TTL index to automatically delete old transactions after 30 days
// Comment this out if you want to keep all transactions permanently
// transactionSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

export const TransactionModel: Model<TransactionDocument> = mongoose.model<TransactionDocument>(
    'Transaction',
    transactionSchema
);

export default TransactionModel;
