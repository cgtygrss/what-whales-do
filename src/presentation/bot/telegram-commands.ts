/**
 * Telegram Bot Command Handler
 * Handles all Telegram bot commands and callbacks.
 * Works in both DM and group chats.
 */

import TelegramBot from 'node-telegram-bot-api';
import {
    ITransactionRepository,
    ISubscriptionRepository,
    ITweetGenerator,
    ITwitterService,
} from '../../core/interfaces';
import { ParsedTransactionDTO, TelegramConfig } from '../../shared/types';
import { getSolscanTxUrl } from '../../shared/utils';
import logger from '../../shared/utils/logger';

/**
 * Optional callback invoked when subscription state changes,
 * letting ApplicationService invalidate its subscriber cache.
 */
export type OnSubscriptionChange = () => void;

export class TelegramCommandHandler {
    private onSubscriptionChange: OnSubscriptionChange | null = null;
    private adminChatIds: Set<string>;

    constructor(
        private readonly bot: TelegramBot,
        private readonly transactionRepository: ITransactionRepository,
        private readonly subscriptionRepository: ISubscriptionRepository,
        private readonly tweetGenerator: ITweetGenerator,
        private readonly twitterService: ITwitterService,
        telegramConfig?: Pick<TelegramConfig, 'adminChatIds'>,
    ) {
        this.adminChatIds = new Set(telegramConfig?.adminChatIds ?? []);
    }

    /**
     * Set a callback that fires when a user subscribes/unsubscribes.
     */
    setOnSubscriptionChange(cb: OnSubscriptionChange): void {
        this.onSubscriptionChange = cb;
    }

    /**
     * Register all command handlers
     */
    register(): void {
        this.registerCommands();
        this.registerCallbackHandlers();
        logger.info('Telegram command handlers registered');
    }

    private registerCommands(): void {
        // /start command — auto-subscribe and show menu
        this.bot.onText(/^\/start(@\w+)?$/i, async (msg) => {
            const chatId = String(msg.chat.id);
            const isSubscribed = await this.subscriptionRepository.isSubscribed(chatId);

            const welcome = msg.chat.type === 'private'
                ? '🐋 Welcome to What Whales Do!'
                : '🐋 What Whales Do bot added to group!';

            if (!isSubscribed) {
                await this.subscriptionRepository.subscribe(chatId);
                this.onSubscriptionChange?.();
                await this.sendMainMenu(
                    msg.chat.id,
                    `${welcome}\n\n✅ You are now subscribed to whale alerts.\nYou will receive notifications when whale transactions are detected.`
                );
            } else {
                await this.sendMainMenu(
                    msg.chat.id,
                    `${welcome}\n\n🔔 You are already subscribed to whale alerts.`
                );
            }
        });

        // /help command
        this.bot.onText(/^\/help(@\w+)?$/i, (msg) => {
            const helpText = `🐋 *What Whales Do* — Solana Whale Tracker\n\n` +
                `Available commands:\n` +
                `/menu — Open the interactive menu\n` +
                `/status — Current bot status & subscriber info\n` +
                `/stats — Transaction statistics from DB\n` +
                `/last — Show recent whale transactions\n` +
                `/subscribe — Subscribe to whale alerts for this chat\n` +
                `/unsubscribe — Unsubscribe from alerts\n` +
                `/help — Show this message\n\n` +
                `The bot monitors Solana whale wallets and sends alerts for large transactions (>$50K) directly to subscribed chats.`;
            this.bot.sendMessage(msg.chat.id, helpText, { parse_mode: 'Markdown' });
        });

        // /status command — includes subscriber info
        this.bot.onText(/^\/status(@\w+)?$/i, async (msg) => {
            const uptime = process.uptime();
            const hours = Math.floor(uptime / 3600);
            const minutes = Math.floor((uptime % 3600) / 60);
            const stats = await this.transactionRepository.getStats();
            const subs = await this.subscriptionRepository.findAllActive();
            const chatId = String(msg.chat.id);
            const isSubscribed = await this.subscriptionRepository.isSubscribed(chatId);

            const text = `🐋 *Bot Status*\n\n` +
                `⏱ Uptime: ${hours}h ${minutes}m\n` +
                `📊 Total txns: ${stats.total}\n` +
                `🐋 Whale txns: ${stats.whaleTransactions}\n` +
                `📰 Tweets posted: ${stats.tweeted}\n` +
                `👥 Active subscribers: ${subs.length}\n` +
                `🔔 This chat: ${isSubscribed ? 'Subscribed ✅' : 'Not subscribed ❌'}`;

            this.bot.sendMessage(msg.chat.id, text, { parse_mode: 'Markdown' });
        });

        // /stats command
        this.bot.onText(/^\/stats(@\w+)?$/i, async (msg) => {
            const stats = await this.transactionRepository.getStats();
            const text = `📊 *DB Statistics*\n\n` +
                `Total transactions: ${stats.total}\n` +
                `Whale transactions: ${stats.whaleTransactions}\n` +
                `Tweeted: ${stats.tweeted}`;
            this.bot.sendMessage(msg.chat.id, text, { parse_mode: 'Markdown' });
        });

        // /last command
        this.bot.onText(/^\/last(?:@\w+)?(?:\s+(\d+))?$/i, async (msg, match) => {
            const count = Math.min(20, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 5));
            const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000); // Last 7 days
            const whaleTxs = (await this.transactionRepository.getWhaleTransactions(since)).slice(0, count);

            if (whaleTxs.length === 0) {
                this.bot.sendMessage(msg.chat.id, 'No recent large transactions found.');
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
        this.bot.onText(/^\/subscribe(@\w+)?$/i, async (msg) => {
            const chatId = String(msg.chat.id);
            const isSubscribed = await this.subscriptionRepository.isSubscribed(chatId);

            if (isSubscribed) {
                this.bot.sendMessage(msg.chat.id, '🔔 This chat is already subscribed to whale alerts.');
                return;
            }

            await this.subscriptionRepository.subscribe(chatId);
            this.onSubscriptionChange?.();
            this.bot.sendMessage(msg.chat.id,
                '🔔 Subscribed to whale alerts!\n\n' +
                'You will now receive notifications when whale transactions are detected on Solana.\n' +
                'Use /unsubscribe to stop receiving alerts.'
            );
        });

        // /unsubscribe command
        this.bot.onText(/^\/unsubscribe(@\w+)?$/i, async (msg) => {
            const chatId = String(msg.chat.id);
            const unsubscribed = await this.subscriptionRepository.unsubscribe(chatId);
            this.onSubscriptionChange?.();

            if (unsubscribed) {
                this.bot.sendMessage(msg.chat.id,
                    '🔕 Unsubscribed from whale alerts.\n\n' +
                    'You will no longer receive whale transaction notifications.\n' +
                    'Use /subscribe to re-enable alerts.'
                );
            } else {
                this.bot.sendMessage(msg.chat.id, 'You were not subscribed to alerts.');
            }
        });

        // /menu command
        this.bot.onText(/^\/menu(@\w+)?$/i, (msg) => {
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
                } else if (data === 'menu_subscribe') {
                    await this.handleSubscribeCallback(chatId, query.id);
                } else if (data === 'menu_unsubscribe') {
                    await this.handleUnsubscribeCallback(chatId, query.id);
                } else if (data.startsWith('post_twitter:')) {
                    // Only admins can post tweets
                    const chatIdStr = String(chatId);
                    if (this.adminChatIds.size > 0 && !this.adminChatIds.has(chatIdStr)) {
                        await this.bot.answerCallbackQuery(query.id, { text: '⛔ Only admins can post tweets' });
                        return;
                    }
                    await this.handlePostTwitterCallback(data, chatId, query.id);
                }
            } catch (error) {
                logger.error('Error handling callback:', error);
            }
        });
    }

    private async sendMainMenu(chatId: number, title?: string): Promise<void> {
        // Check subscription status for this chat
        const isSubscribed = await this.subscriptionRepository.isSubscribed(String(chatId));

        const text = title || 'What would you like to do?';
        const keyboard = {
            inline_keyboard: [
                [
                    { text: '📊 Status', callback_data: 'menu_status' },
                    { text: '📈 Stats', callback_data: 'menu_stats' },
                ],
                [
                    { text: '� Recent Large Txns', callback_data: 'menu_recent' },
                ],
                [
                    isSubscribed
                        ? { text: '🔕 Unsubscribe', callback_data: 'menu_unsubscribe' }
                        : { text: '🔔 Subscribe', callback_data: 'menu_subscribe' },
                ],
            ],
        };

        await this.bot.sendMessage(chatId, text, {
            reply_markup: keyboard as any,
        });
    }

    // ─── Callback Handlers ───────────────────────────────────────────

    private async handleStatusCallback(chatId: number, queryId: string): Promise<void> {
        const uptime = process.uptime();
        const hours = Math.floor(uptime / 3600);
        const mins = Math.floor((uptime % 3600) / 60);
        const stats = await this.transactionRepository.getStats();
        const subs = await this.subscriptionRepository.findAllActive();
        const isSubscribed = await this.subscriptionRepository.isSubscribed(String(chatId));

        const text = `🐋 *Bot Status*\n\n` +
            `⏱ Uptime: ${hours}h ${mins}m\n` +
            `📊 Total txns: ${stats.total}\n` +
            `🐋 Whale txns: ${stats.whaleTransactions}\n` +
            `👥 Active subscribers: ${subs.length}\n` +
            `🔔 This chat: ${isSubscribed ? 'Subscribed ✅' : 'Not subscribed ❌'}`;

        await this.bot.sendMessage(chatId, text, { parse_mode: 'Markdown' });
        await this.bot.answerCallbackQuery(queryId);
    }

    private async handleStatsCallback(chatId: number, queryId: string): Promise<void> {
        const stats = await this.transactionRepository.getStats();
        const text = `📊 *DB Statistics*\n\nTotal: ${stats.total}\n` +
            `Whale txns: ${stats.whaleTransactions}\nTweeted: ${stats.tweeted}`;

        await this.bot.sendMessage(chatId, text, { parse_mode: 'Markdown' });
        await this.bot.answerCallbackQuery(queryId);
    }

    private async handleSubscribeCallback(chatId: number, queryId: string): Promise<void> {
        const chatIdStr = String(chatId);
        const isSubscribed = await this.subscriptionRepository.isSubscribed(chatIdStr);

        if (isSubscribed) {
            await this.bot.sendMessage(chatId, '🔔 This chat is already subscribed.');
        } else {
            await this.subscriptionRepository.subscribe(chatIdStr);
            this.onSubscriptionChange?.();
            await this.bot.sendMessage(chatId,
                '🔔 Subscribed to whale alerts!\n\n' +
                'You will now receive notifications for whale transactions on Solana.'
            );
        }

        await this.bot.answerCallbackQuery(queryId);
    }

    private async handleUnsubscribeCallback(chatId: number, queryId: string): Promise<void> {
        const chatIdStr = String(chatId);
        const unsubscribed = await this.subscriptionRepository.unsubscribe(chatIdStr);
        this.onSubscriptionChange?.();

        if (unsubscribed) {
            await this.bot.sendMessage(chatId,
                '🔕 Unsubscribed from whale alerts.\n\n' +
                'Use /subscribe or the menu to re-enable.'
            );
        } else {
            await this.bot.sendMessage(chatId, 'You were not subscribed.');
        }

        await this.bot.answerCallbackQuery(queryId);
    }

    private async handleRecentCallback(chatId: number, queryId: string): Promise<void> {
        const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000); // Last 7 days
        const whaleTxs = (await this.transactionRepository.getWhaleTransactions(since)).slice(0, 5);

        if (whaleTxs.length === 0) {
            await this.bot.sendMessage(chatId, 'No recent large transactions found.');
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
