/**
 * Transaction Domain Entity
 * Represents a blockchain transaction with business logic.
 */

import {
    TransactionEntity,
    TransactionType,
    TokenInfo,
    AlertType,
    AlertQualityMetadata,
} from '../../shared/types';

export class Transaction implements TransactionEntity {
    public id?: string;
    public signature: string;
    public type: TransactionType;
    public walletAddress: string;
    public tokenMint?: string;
    public tokenSymbol?: string;
    public tokenName?: string;
    public amountToken?: number;
    public amountSol: number;
    public amountUsd: number;
    public timestamp: Date;
    public slot: number;
    public fromToken?: TokenInfo;
    public toToken?: TokenInfo;
    public alertType?: AlertType;
    public alertMetadata?: AlertQualityMetadata;
    public tweeted: boolean;
    public tweetId?: string;
    public telegramSent: boolean;
    public telegramMessageId?: string;
    public isWhaleTransaction: boolean;

    constructor(data: TransactionEntity) {
        this.id = data.id;
        this.signature = data.signature;
        this.type = data.type;
        this.walletAddress = data.walletAddress;
        this.tokenMint = data.tokenMint;
        this.tokenSymbol = data.tokenSymbol;
        this.tokenName = data.tokenName;
        this.amountToken = data.amountToken;
        this.amountSol = data.amountSol;
        this.amountUsd = data.amountUsd;
        this.timestamp = data.timestamp;
        this.slot = data.slot;
        this.fromToken = data.fromToken;
        this.toToken = data.toToken;
        this.alertType = data.alertType;
        this.alertMetadata = data.alertMetadata;
        this.tweeted = data.tweeted;
        this.tweetId = data.tweetId;
        this.telegramSent = data.telegramSent;
        this.telegramMessageId = data.telegramMessageId;
        this.isWhaleTransaction = data.isWhaleTransaction;
    }

    exceedsSolThreshold(threshold: number): boolean {
        return this.amountSol >= threshold;
    }

    exceedsUsdThreshold(threshold: number): boolean {
        return this.amountUsd >= threshold;
    }

    markAsWhale(alertType: AlertType = 'WHALE'): void {
        this.isWhaleTransaction = true;
        this.alertType = alertType;
    }

    markAsHighValue(): void {
        this.alertType = 'HIGH_VALUE';
    }

    recordTweet(tweetId: string): void {
        this.tweeted = true;
        this.tweetId = tweetId;
    }

    recordTelegram(messageId: string): void {
        this.telegramSent = true;
        this.telegramMessageId = messageId;
    }

    isSwap(): boolean {
        return this.type === 'SWAP';
    }

    isBuy(): boolean {
        return this.type === 'BUY';
    }

    isSell(): boolean {
        return this.type === 'SELL';
    }

    getDescription(): string {
        const amount = `${this.amountSol.toFixed(2)} SOL ($${this.amountUsd.toFixed(2)})`;
        const token = this.tokenSymbol || 'tokens';

        switch (this.type) {
            case 'BUY':
                return `Bought ${token} for ${amount}`;
            case 'SELL':
                return `Sold ${token} for ${amount}`;
            case 'SWAP':
                if (this.fromToken && this.toToken) {
                    return `Swapped ${this.fromToken.symbol || 'tokens'} → ${this.toToken.symbol || 'tokens'} (${amount})`;
                }
                return `Swapped ${amount} worth of tokens`;
            default:
                return `${(this.type as string).toLowerCase()} ${amount}`;
        }
    }

    getAge(): { value: number; unit: 'seconds' | 'minutes' | 'hours' | 'days' } {
        const seconds = Math.floor((Date.now() - this.timestamp.getTime()) / 1000);

        if (seconds < 60) return { value: seconds, unit: 'seconds' };
        if (seconds < 3600) return { value: Math.floor(seconds / 60), unit: 'minutes' };
        if (seconds < 86400) return { value: Math.floor(seconds / 3600), unit: 'hours' };
        return { value: Math.floor(seconds / 86400), unit: 'days' };
    }

    wasAlerted(): boolean {
        return this.tweeted || this.telegramSent;
    }

    toEntity(): TransactionEntity {
        return {
            id: this.id,
            signature: this.signature,
            type: this.type,
            walletAddress: this.walletAddress,
            tokenMint: this.tokenMint,
            tokenSymbol: this.tokenSymbol,
            tokenName: this.tokenName,
            amountToken: this.amountToken,
            amountSol: this.amountSol,
            amountUsd: this.amountUsd,
            timestamp: this.timestamp,
            slot: this.slot,
            fromToken: this.fromToken,
            toToken: this.toToken,
            alertType: this.alertType,
            alertMetadata: this.alertMetadata,
            tweeted: this.tweeted,
            tweetId: this.tweetId,
            telegramSent: this.telegramSent,
            telegramMessageId: this.telegramMessageId,
            isWhaleTransaction: this.isWhaleTransaction,
        };
    }
}
