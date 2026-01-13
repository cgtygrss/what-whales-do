import { ParsedTransaction, TweetContent } from '../types';
import {
    formatUsd,
    formatSol,
    truncateAddress,
    getSolscanTxUrl,
    getTransactionEmoji
} from '../utils/helpers';

/**
 * Tweet templates for different transaction types
 */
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

/**
 * Service for generating tweet content
 */
export class TweetGeneratorService {
    /**
     * Generate tweet content for a whale transaction
     */
    generateTweet(transaction: ParsedTransaction): TweetContent {
        const template = this.selectTemplate(transaction);
        const text = this.formatTemplate(template, transaction);

        return {
            text: this.truncateToTwitterLimit(text),
            transaction,
        };
    }

    /**
     * Select appropriate template based on transaction type
     */
    private selectTemplate(transaction: ParsedTransaction): string {
        // Use high value move templates if flagged
        if (transaction.alertType === 'HIGH_VALUE') {
            const templates = TWEET_TEMPLATES.high_value_move;
            return templates[Math.floor(Math.random() * templates.length)];
        }

        let templates: string[];

        switch (transaction.type) {
            case 'SWAP':
                // Use swap templates if we have from/to token info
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

        // Random template selection for variety
        const index = Math.floor(Math.random() * templates.length);
        return templates[index];
    }

    /**
     * Format template with transaction data
     */
    private formatTemplate(template: string, tx: ParsedTransaction): string {
        const emoji = getTransactionEmoji(tx.type);
        const amount = formatSol(tx.amountSol);
        const value = formatUsd(tx.amountUsd);
        const wallet = truncateAddress(tx.walletAddress);
        const link = getSolscanTxUrl(tx.signature);
        const token = tx.tokenSymbol || 'tokens';

        // Action words based on type
        const actionMap: Record<string, { present: string; past: string }> = {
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

        // Handle swap-specific placeholders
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

    /**
     * Truncate text to Twitter's 280 character limit
     */
    private truncateToTwitterLimit(text: string): string {
        const maxLength = 280;

        if (text.length <= maxLength) {
            return text;
        }

        // Try to truncate at a natural break point
        const truncated = text.slice(0, maxLength - 3);
        const lastNewline = truncated.lastIndexOf('\n');
        const lastSpace = truncated.lastIndexOf(' ');

        const breakPoint = Math.max(lastNewline, lastSpace, maxLength - 50);

        return text.slice(0, breakPoint) + '...';
    }

    /**
     * Generate a thread for detailed whale analysis
     */
    generateThread(transaction: ParsedTransaction): string[] {
        const tweets: string[] = [];
        const emoji = getTransactionEmoji(transaction.type);

        // Tweet 1: Main alert
        tweets.push(
            `🐋 WHALE THREAD ${emoji}\n\n` +
            `A massive ${transaction.type.toLowerCase()} just happened on Solana!\n\n` +
            `Amount: ${formatSol(transaction.amountSol)}\n` +
            `Value: ${formatUsd(transaction.amountUsd)}\n\n` +
            `Let's break it down 🧵👇`
        );

        // Tweet 2: Transaction details
        tweets.push(
            `📊 Transaction Details:\n\n` +
            `• Type: ${transaction.type}\n` +
            `• Wallet: ${truncateAddress(transaction.walletAddress, 6)}\n` +
            `• Time: ${transaction.timestamp.toISOString()}\n\n` +
            `View on Solscan:\n${getSolscanTxUrl(transaction.signature)}`
        );

        // Tweet 3: Token info (if available)
        if (transaction.tokenSymbol || transaction.fromToken || transaction.toToken) {
            let tokenInfo = `🪙 Token Info:\n\n`;

            if (transaction.fromToken) {
                tokenInfo += `From: ${transaction.fromToken.symbol || truncateAddress(transaction.fromToken.mint)}\n`;
            }
            if (transaction.toToken) {
                tokenInfo += `To: ${transaction.toToken.symbol || truncateAddress(transaction.toToken.mint)}\n`;
            }
            if (transaction.tokenSymbol && !transaction.fromToken) {
                tokenInfo += `Token: ${transaction.tokenSymbol}\n`;
            }

            tweets.push(tokenInfo);
        }

        // Tweet 4: Call to action
        tweets.push(
            `🔔 Want more whale alerts?\n\n` +
            `Follow for real-time updates on big Solana moves!\n\n` +
            `#Solana #Crypto #WhaleAlert #DeFi`
        );

        return tweets.map(t => this.truncateToTwitterLimit(t));
    }

    /**
     * Generate a summary tweet for multiple transactions
     */
    generateSummary(transactions: ParsedTransaction[]): string {
        const totalSol = transactions.reduce((sum, tx) => sum + tx.amountSol, 0);
        const totalUsd = transactions.reduce((sum, tx) => sum + tx.amountUsd, 0);
        const buys = transactions.filter(tx => tx.type === 'BUY').length;
        const sells = transactions.filter(tx => tx.type === 'SELL').length;
        const swaps = transactions.filter(tx => tx.type === 'SWAP').length;

        return this.truncateToTwitterLimit(
            `📊 Whale Activity Summary\n\n` +
            `🔄 ${swaps} Swaps\n` +
            `🟢 ${buys} Buys\n` +
            `🔴 ${sells} Sells\n\n` +
            `💰 Total Volume: ${formatSol(totalSol)}\n` +
            `💵 Est. Value: ${formatUsd(totalUsd)}\n\n` +
            `#Solana #Crypto #WhaleWatch`
        );
    }
}

export const tweetGeneratorService = new TweetGeneratorService();
export default tweetGeneratorService;
