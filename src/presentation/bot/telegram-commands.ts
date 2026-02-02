/**
 * Telegram Bot Command Handler
 * Handles all Telegram bot commands and callbacks
 */

import TelegramBot from 'node-telegram-bot-api';
import {
    ITransactionRepository,
    ISubscriptionRepository,
    ITweetGenerator,
    ITwitterService,
} from '../../core/interfaces';
import { ParsedTransactionDTO } from '../../shared/types';
import { getSolscanTxUrl } from '../../shared/utils';
import logger from '../../shared/utils/logger';

export class TelegramCommandHandler {
    constructor(
        private readonly bot: TelegramBot,
        private readonly transactionRepository: ITransactionRepository,
        private readonly subscriptionRepository: ISubscriptionRepository,
    // private readonly premiumRepository: IPremiumRepository,
        private readonly tweetGenerator: ITweetGenerator,
        private readonly twitterService: ITwitterService,
    // private readonly config: AppConfig
    ) {}

    /**
     * Register all command handlers
     */
    register(): void {
        this.registerCommands();
        this.registerCallbackHandlers();
        logger.info('Telegram command handlers registered');
    }

    private registerCommands(): void {
        // /start command
        this.bot.onText(/\/start/i, async (msg) => {
            await this.sendMainMenu(msg.chat.id, '🐋 Welcome to What Whales Do bot!');
        });

        // /help command
        this.bot.onText(/\/help/i, (msg) => {
            const helpText = `Available commands:\n` +
                `/menu - Open the interactive menu\n` +
                `/status - Current bot status\n` +
                `/stats - Transaction statistics from DB\n` +
                `/last - Show recent whale transactions\n` +
                `/subscribe - Subscribe to alerts for this chat\n` +
                `/unsubscribe - Unsubscribe from alerts for this chat\n` +
                `/help - Show this message`;
            this.bot.sendMessage(msg.chat.id, helpText);
        });

        // /status command
        this.bot.onText(/\/status/i, async (msg) => {
            const uptime = process.uptime();
            const hours = Math.floor(uptime / 3600);
            const minutes = Math.floor((uptime % 3600) / 60);
            const stats = await this.transactionRepository.getStats();
            
            const text = `🐋 Status:\nUptime: ${hours}h ${minutes}m\n` +
                `Total txns: ${stats.total}\n` +
                `Whale txns: ${stats.whaleTransactions}\n` +
                `Tweets posted: ${stats.tweeted}`;
            
            this.bot.sendMessage(msg.chat.id, text);
        });

        // /stats command
        this.bot.onText(/\/stats/i, async (msg) => {
            const stats = await this.transactionRepository.getStats();
            const text = `📊 DB Stats:\n` +
                `Total transactions: ${stats.total}\n` +
                `Whale transactions: ${stats.whaleTransactions}\n` +
                `Tweeted: ${stats.tweeted}`;
            this.bot.sendMessage(msg.chat.id, text);
        });

        // /last command
        this.bot.onText(/\/last(?: (\d+))?/i, async (msg, match) => {
            const count = Math.min(20, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 5));
            const txs = await this.transactionRepository.getRecent(100);
            const whaleTxs = txs.filter(t => t.isWhaleTransaction).slice(0, count);

            if (whaleTxs.length === 0) {
                this.bot.sendMessage(msg.chat.id, 'No recent whale transactions found.');
                return;
            }

            for (const t of whaleTxs) {
                const parsed: ParsedTransactionDTO = {
                    signature: t.signature,
                    type: t.type,
                    timestamp: t.timestamp,
                    slot: t.slot ?? 0,
                    walletAddress: t.walletAddress,
                    amountSol: t.amountSol,
                    amountUsd: t.amountUsd,
                    tokenMint: t.tokenMint,
                    tokenSymbol: t.tokenSymbol,
                    alertType: t.alertType,
                };

                const content = this.tweetGenerator.generateTweet(parsed);
                const keyboard = {
                    inline_keyboard: [
                        [
                            { text: '📰 Share to Twitter', callback_data: `post_twitter:${t.signature}` },
                            { text: '🔗 View on Solscan', url: getSolscanTxUrl(t.signature) }
                        ]
                    ]
                };

                await this.bot.sendMessage(msg.chat.id, content.text, {
                    parse_mode: 'Markdown',
                    reply_markup: keyboard as any,
                });
            }
        });

        // /subscribe command
        this.bot.onText(/\/subscribe/i, async (msg) => {
            const chatId = String(msg.chat.id);
            await this.subscriptionRepository.subscribe(chatId);
            this.bot.sendMessage(msg.chat.id, '🔔 Subscribed to whale alerts for this chat');
        });

        // /unsubscribe command
        this.bot.onText(/\/unsubscribe/i, async (msg) => {
            const chatId = String(msg.chat.id);
            const ok = await this.subscriptionRepository.unsubscribe(chatId);
            if (ok) {
                this.bot.sendMessage(msg.chat.id, '🔕 Unsubscribed from whale alerts for this chat');
            } else {
                this.bot.sendMessage(msg.chat.id, 'You were not subscribed');
            }
        });

        // /menu command
        this.bot.onText(/\/menu/i, (msg) => {
            this.sendMainMenu(msg.chat.id);
        });
    }

    private registerCallbackHandlers(): void {
        this.bot.on('callback_query', async (query) => {
            try {
                const data = query.data || '';
                const chatId = query.message?.chat.id;

                if (!chatId) return;

                if (data === 'menu_status') {
                    await this.handleStatusCallback(chatId, query.id);
                } else if (data === 'menu_stats') {
                    await this.handleStatsCallback(chatId, query.id);
                } else if (data === 'menu_recent') {
                    await this.handleRecentCallback(chatId, query.id);
                } else if (data.startsWith('post_twitter:')) {
                    await this.handlePostTwitterCallback(data, chatId, query.id);
                }
            } catch (error) {
                logger.error('Error handling callback:', error);
            }
        });
    }

    private async sendMainMenu(chatId: number, title?: string): Promise<void> {
        const text = title || 'What would you like to do?';
        const keyboard = {
            inline_keyboard: [
                [
                    { text: '📊 Status', callback_data: 'menu_status' },
                    { text: '📈 Stats', callback_data: 'menu_stats' },
                ],
                [
                    { text: '🐋 Recent Whales', callback_data: 'menu_recent' },
                ],
                [
                    { text: '🔔 Subscribe', callback_data: 'menu_subscribe' },
                    { text: '🔕 Unsubscribe', callback_data: 'menu_unsubscribe' },
                ],
            ],
        };

        await this.bot.sendMessage(chatId, text, {
            reply_markup: keyboard as any,
        });
    }

    private async handleStatusCallback(chatId: number, queryId: string): Promise<void> {
        const uptime = process.uptime();
        const hours = Math.floor(uptime / 3600);
        const mins = Math.floor((uptime % 3600) / 60);
        const stats = await this.transactionRepository.getStats();
        
        const text = `🐋 Status:\nUptime: ${hours}h ${mins}m\n` +
            `Total txns: ${stats.total}\nWhale txns: ${stats.whaleTransactions}`;
        
        await this.bot.sendMessage(chatId, text);
        await this.bot.answerCallbackQuery(queryId);
    }

    private async handleStatsCallback(chatId: number, queryId: string): Promise<void> {
        const stats = await this.transactionRepository.getStats();
        const text = `📊 DB Stats:\nTotal: ${stats.total}\n` +
            `Whale txns: ${stats.whaleTransactions}\nTweeted: ${stats.tweeted}`;
        
        await this.bot.sendMessage(chatId, text);
        await this.bot.answerCallbackQuery(queryId);
    }

    private async handleRecentCallback(chatId: number, queryId: string): Promise<void> {
        const txs = await this.transactionRepository.getRecent(100);
        const whaleTxs = txs.filter(t => t.isWhaleTransaction).slice(0, 5);

        if (whaleTxs.length === 0) {
            await this.bot.sendMessage(chatId, 'No recent whale transactions found');
            await this.bot.answerCallbackQuery(queryId);
            return;
        }

        for (const t of whaleTxs) {
            const parsed: ParsedTransactionDTO = {
                signature: t.signature,
                type: t.type,
                timestamp: t.timestamp,
                slot: t.slot ?? 0,
                walletAddress: t.walletAddress,
                amountSol: t.amountSol,
                amountUsd: t.amountUsd,
                tokenMint: t.tokenMint,
                tokenSymbol: t.tokenSymbol,
                alertType: t.alertType,
            };

            const content = this.tweetGenerator.generateTweet(parsed);
            const keyboard = {
                inline_keyboard: [[
                    { text: '📰 Share to Twitter', callback_data: `post_twitter:${t.signature}` },
                    { text: '🔗 View on Solscan', url: getSolscanTxUrl(t.signature) }
                ]]
            };

            await this.bot.sendMessage(chatId, content.text, {
                parse_mode: 'Markdown',
                reply_markup: keyboard as any,
            });
        }

        await this.bot.answerCallbackQuery(queryId);
    }

    private async handlePostTwitterCallback(
        data: string,
        chatId: number,
        queryId: string
    ): Promise<void> {
        const signature = data.replace('post_twitter:', '');
        const tx = await this.transactionRepository.findBySignature(signature);

        if (!tx) {
            await this.bot.sendMessage(chatId, 'Transaction not found');
            await this.bot.answerCallbackQuery(queryId);
            return;
        }

        const parsed: ParsedTransactionDTO = {
            signature: tx.signature,
            type: tx.type,
            timestamp: tx.timestamp,
            slot: tx.slot ?? 0,
            walletAddress: tx.walletAddress,
            amountSol: tx.amountSol,
            amountUsd: tx.amountUsd,
            tokenMint: tx.tokenMint,
            tokenSymbol: tx.tokenSymbol,
            alertType: tx.alertType,
        };

        const content = this.tweetGenerator.generateTweet(parsed);
        const result = await this.twitterService.postTweet(content);

        if (result.success) {
            await this.bot.sendMessage(chatId, `✅ Tweet posted! ID: ${result.data}`);
        } else {
            await this.bot.sendMessage(chatId, `❌ Failed to post tweet: ${result.error}`);
        }

        await this.bot.answerCallbackQuery(queryId);
    }
}
