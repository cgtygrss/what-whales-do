/**
 * Tweet Generator Service
 * Implements ITweetGenerator interface
 */

import { ITweetGenerator } from '../../core/interfaces';
import {
    ParsedTransactionDTO,
    TweetContentDTO,
    TransactionType,
} from '../../shared/types';
import {
    formatUsd,
    formatSol,
    truncateAddress,
    getSolscanTxUrl,
    getTransactionEmoji,
} from '../../shared/utils';

const TWEET_TEMPLATES = {
    whale_alert: [
        `🐋 WHALE ALERT!\n\n{emoji} A whale just {action} {amount}!\n\n💰 Value: {value}\n📊 Type: {type}\n👛 Wallet: {wallet}\n\n🔗 {link}\n\n#Solana #Crypto #WhaleAlert`,
        `🚨 BIG MOVE DETECTED!\n\n{emoji} {amount} just got {action_past}!\n\n💵 {value}\n🔄 {type}\n\n{link}\n\n#SOL #WhaleWatch #Solana`,
        `👀 Whale Activity Spotted!\n\n{emoji} {type}: {amount}\n💎 Value: {value}\n\nTx: {link}\n\n#Solana #Whale #Crypto`,
        `🐳 WHALE INCOMING!\n\n{emoji} Someone just made a {amount} {type_lower}!\n\nEstimated value: {value}\n\nFull details: {link}\n\n#Solana #CryptoWhales`,
    ],
    high_value_move: [
        `🚀 HIGH VALUE MOVE!\n\n{emoji} A transaction of {amount} just happened on #Solana!\n\n💰 Value: {value}\n📊 Type: {type}\n👛 Wallet: {wallet}\n\n🔗 {link}\n\n#Solana #DeFi #LargeMove`,
        `⚡ Large Transaction Detected!\n\n{emoji} {amount} ({value}) moved in a {type_lower}!\n\n👛 {wallet}\n\n{link}\n\n#SOL #Solana #CryptoAlert`,
    ],
    swap: [
        `🔄 Major Swap!\n\n{from_token} ➡️ {to_token}\n\n💰 Size: ~{value}\n👛 {wallet}\n\n{link}\n\n#Solana #DeFi #Swap`,
        `💱 Big swap just happened!\n\n{emoji} {amount} {type}\n\n{link}\n\n#SOL #Trading`,
    ],
    buy: [
        `🟢 HUGE BUY!\n\n{amount} worth of {token} just got scooped up!\n\n💵 {value}\n\n{link}\n\n#Solana #Bullish`,
        `📈 Whale is BUYING!\n\n{emoji} {amount} {token}\n\nSomeone's loading up! 👀\n\n{link}\n\n#Solana #Crypto`,
    ],
    sell: [
        `🔴 Large SELL detected!\n\n{amount} {token} just got dumped!\n\n💵 {value}\n\n{link}\n\n#Solana #Crypto`,
        `📉 Whale SELLING!\n\n{emoji} {amount} worth sold\n\n{link}\n\n#Solana #Trading`,
    ],
};

export class TweetGeneratorService implements ITweetGenerator {
    generateTweet(transaction: ParsedTransactionDTO): TweetContentDTO {
        const template = this.selectTemplate(transaction);
        const text = this.formatTemplate(template, transaction);

        return {
            text: this.truncateToTwitterLimit(text),
            transaction,
        };
    }

    generateThread(transaction: ParsedTransactionDTO): string[] {
        const mainTweet = this.generateTweet(transaction);
        
        // For now, single tweet. Can be extended for multi-tweet threads
        const followUp = `📊 More details:\n\n` +
            `• Signature: ${transaction.signature.slice(0, 16)}...\n` +
            `• Timestamp: ${transaction.timestamp.toISOString()}\n` +
            `• Slot: ${transaction.slot}\n\n` +
            `View full tx: ${getSolscanTxUrl(transaction.signature)}`;

        return [mainTweet.text, followUp];
    }

    private selectTemplate(transaction: ParsedTransactionDTO): string {
        if (transaction.alertType === 'HIGH_VALUE') {
            const templates = TWEET_TEMPLATES.high_value_move;
            return templates[Math.floor(Math.random() * templates.length)];
        }

        let templates: string[];

        switch (transaction.type) {
            case 'SWAP':
                if (transaction.fromToken && transaction.toToken) {
                    templates = TWEET_TEMPLATES.swap;
                } else {
                    templates = TWEET_TEMPLATES.whale_alert;
                }
                break;
            case 'BUY':
                templates = TWEET_TEMPLATES.buy;
                break;
            case 'SELL':
                templates = TWEET_TEMPLATES.sell;
                break;
            default:
                templates = TWEET_TEMPLATES.whale_alert;
        }

        return templates[Math.floor(Math.random() * templates.length)];
    }

    private formatTemplate(
        template: string,
        tx: ParsedTransactionDTO
    ): string {
        const emoji = getTransactionEmoji(tx.type);
        const amount = formatSol(tx.amountSol);
        const value = formatUsd(tx.amountUsd);
        const wallet = truncateAddress(tx.walletAddress);
        const link = getSolscanTxUrl(tx.signature);
        const token = tx.tokenSymbol || 'tokens';

        const actionMap: Record<TransactionType, { present: string; past: string }> = {
            BUY: { present: 'bought', past: 'purchased' },
            SELL: { present: 'sold', past: 'sold' },
            SWAP: { present: 'swapped', past: 'swapped' },
        };

        const action = actionMap[tx.type] || { present: 'moved', past: 'moved' };

        let result = template
            .replace(/{emoji}/g, emoji)
            .replace(/{amount}/g, amount)
            .replace(/{value}/g, value)
            .replace(/{wallet}/g, wallet)
            .replace(/{link}/g, link)
            .replace(/{type}/g, tx.type)
            .replace(/{type_lower}/g, tx.type.toLowerCase())
            .replace(/{action}/g, action.present)
            .replace(/{action_past}/g, action.past)
            .replace(/{token}/g, token);

        if (tx.fromToken && tx.toToken) {
            result = result
                .replace(/{from_token}/g, tx.fromToken.symbol || truncateAddress(tx.fromToken.mint))
                .replace(/{to_token}/g, tx.toToken.symbol || truncateAddress(tx.toToken.mint));
        } else {
            result = result
                .replace(/{from_token}/g, 'Token')
                .replace(/{to_token}/g, 'Token');
        }

        return result;
    }

    private truncateToTwitterLimit(text: string): string {
        const maxLength = 280;
        if (text.length <= maxLength) return text;

        // Find last complete sentence or word
        const truncated = text.slice(0, maxLength - 3);
        const lastSpace = truncated.lastIndexOf(' ');
        return truncated.slice(0, lastSpace) + '...';
    }
}
