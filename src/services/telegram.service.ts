import Bottleneck from 'bottleneck';
import TelegramBot from 'node-telegram-bot-api';
import { getConfig } from '../config';
import logger from '../utils/logger';
import { ParsedTransaction } from '../types';
import { tweetGeneratorService } from './tweet-generator.service';
import { transactionRepository } from '../repositories/transaction.repository';
import { subscriptionRepository } from '../repositories/subscription.repository';
import { twitterService } from './twitter.service';
import { getSolscanTxUrl } from '../utils/helpers';
import { premiumRepository } from '../repositories/premium.repository';

/**
 * Service for sending messages to Telegram
 */
export class TelegramService {
    private bot: TelegramBot | null = null;
    private limiter: Bottleneck;
    private enabled: boolean;
    private dryRun: boolean;
    private chatId: string;
    private pendingPayment: Map<string, boolean> = new Map();
    private pendingCheckWallet: Map<string, boolean> = new Map();

    constructor() {
        const config = getConfig();
        this.enabled = config.telegram.enabled;
        this.dryRun = config.dryRun;
        this.chatId = config.telegram.chatId;

        // Rate limit to be polite to Telegram (1 message per second)
        this.limiter = new Bottleneck({ minTime: 1000, maxConcurrent: 1 });

        if (this.enabled && !this.dryRun && config.telegram.botToken) {
            this.initializeBot(config.telegram.botToken);
        } else {
            logger.info(`Telegram service initialized (enabled: ${this.enabled}, dryRun: ${this.dryRun})`);
        }
    }

    private initializeBot(token: string): void {
        try {
            this.bot = new TelegramBot(token, { polling: true });

            // Command handlers
            this.bot.onText(/\/start/i, async (msg) => {
                const chatId = msg.chat.id;
                await this.sendMainMenu(chatId, '🐋 Welcome to What Whales Do bot!');
            });

            this.bot.onText(/\/help/i, (msg) => {
                const chatId = msg.chat.id;
                const helpText = `Available commands:\n` +
                    `/menu - Open the interactive menu\n` +
                    `/status - Current bot status\n` +
                    `/stats - Transaction statistics from DB\n` +
                    `/last - Show recent whale transactions\n` +
                    `/subscribe - Subscribe to alerts for this chat\n` +
                    `/unsubscribe - Unsubscribe from alerts for this chat\n` +
                    `/help - Show this message`;
                this.bot!.sendMessage(chatId, helpText);
            });

            this.bot.onText(/\/status/i, async (msg) => {
                const chatId = msg.chat.id;
                const uptime = process.uptime();
                const uptimeHours = Math.floor(uptime / 3600);
                const uptimeMinutes = Math.floor((uptime % 3600) / 60);
                const stats = await transactionRepository.getStats();
                const text = `🐋 Status:\nUptime: ${uptimeHours}h ${uptimeMinutes}m\nTotal txns: ${stats.total}\nWhale txns: ${stats.whaleTransactions}\nTweets posted: ${stats.tweeted}`;
                this.bot!.sendMessage(chatId, text);
            });

            this.bot.onText(/\/stats/i, async (msg) => {
                const chatId = msg.chat.id;
                const stats = await transactionRepository.getStats();
                const text = `📊 DB Stats:\nTotal transactions: ${stats.total}\nWhale transactions: ${stats.whaleTransactions}\nTweeted: ${stats.tweeted}`;
                this.bot!.sendMessage(chatId, text);
            });

            this.bot.onText(/\/last(?: (\d+))?/i, async (msg, match) => {
                const chatId = msg.chat.id;
                const count = Math.min(20, Math.max(1, match && match[1] ? parseInt(match[1], 10) : 5));
                const txs = (await transactionRepository.getRecent(100)).filter(t => t.isWhaleTransaction).slice(0, count);
                if (txs.length === 0) {
                    this.bot!.sendMessage(chatId, 'No recent transactions found.');
                    return;
                }

                for (const t of txs) {
                    const parsed: ParsedTransaction = {
                        signature: t.signature,
                        type: t.type as any,
                        timestamp: t.timestamp,
                        slot: 0,
                        walletAddress: t.walletAddress,
                        amountSol: t.amountSol,
                        amountUsd: t.amountUsd,
                        tokenMint: t.tokenMint || undefined,
                        tokenSymbol: t.tokenSymbol || undefined,
                        alertType: t.alertType || undefined,
                    };

                    const content = tweetGeneratorService.generateTweet(parsed);
                    const keyboard = {
                        reply_markup: {
                            inline_keyboard: [
                                [
                                    { text: '📰 Share to Twitter', callback_data: `post_twitter:${t.signature}` },
                                    { text: '🔗 View on Solscan', url: getSolscanTxUrl(t.signature) }
                                ]
                            ]
                        }
                    } as any;

                    // Send message with inline keyboard
                    await this.bot!.sendMessage(chatId, content.text, { parse_mode: 'Markdown', reply_markup: keyboard.reply_markup });
                }
            });

            // Subscription commands
            this.bot.onText(/\/subscribe/i, async (msg) => {
                const chatId = String(msg.chat.id);
                await subscriptionRepository.subscribe(chatId);
                this.bot!.sendMessage(msg.chat.id, '🔔 Subscribed to whale alerts for this chat');
            });

            this.bot.onText(/\/unsubscribe/i, async (msg) => {
                const chatId = String(msg.chat.id);
                const ok = await subscriptionRepository.unsubscribe(chatId);
                if (ok) {
                    this.bot!.sendMessage(msg.chat.id, '🔕 Unsubscribed from whale alerts for this chat');
                } else {
                    this.bot!.sendMessage(msg.chat.id, 'You were not subscribed');
                }
            });

            this.bot.onText(/\/menu/i, (msg) => {
                this.sendMainMenu(msg.chat.id);
            });

            // Callback queries for interactive menu and buttons
            this.bot.on('callback_query', async (callbackQuery) => {
                 try {
                     const data = callbackQuery.data || '';
                     const fromId = String(callbackQuery.from.id);
                     const chatId = String(callbackQuery.message?.chat.id || callbackQuery.from.id);

                     if (data === 'menu_status') {
                        const uptime = process.uptime();
                        const hours = Math.floor(uptime / 3600);
                        const mins = Math.floor((uptime % 3600) / 60);
                        const stats = await transactionRepository.getStats();
                        const text = `🐋 Status:\nUptime: ${hours}h ${mins}m\nTotal txns: ${stats.total}\nWhale txns: ${stats.whaleTransactions}`;
                        await this.bot!.sendMessage(chatId, text);
                        await this.bot!.answerCallbackQuery(callbackQuery.id);
                        return;
                    }

                    if (data === 'menu_stats') {
                        const stats = await transactionRepository.getStats();
                        const text = `📊 DB Stats:\nTotal: ${stats.total}\nWhale txns: ${stats.whaleTransactions}\nTweeted: ${stats.tweeted}`;
                        await this.bot!.sendMessage(chatId, text);
                        await this.bot!.answerCallbackQuery(callbackQuery.id);
                        return;
                    }

                    if (data === 'menu_recent') {
                        // Show recent whale txns
                        const txs = (await transactionRepository.getRecent(100)).filter(t => t.isWhaleTransaction).slice(0, 5);
                        if (txs.length === 0) {
                            await this.bot!.sendMessage(chatId, 'No recent whale transactions found');
                            await this.bot!.answerCallbackQuery(callbackQuery.id);
                            return;
                        }

                        for (const t of txs) {
                            const parsed: ParsedTransaction = {
                                signature: t.signature,
                                type: t.type as any,
                                timestamp: t.timestamp,
                                slot: 0,
                                walletAddress: t.walletAddress,
                                amountSol: t.amountSol,
                                amountUsd: t.amountUsd,
                                tokenMint: t.tokenMint || undefined,
                                tokenSymbol: t.tokenSymbol || undefined,
                                alertType: t.alertType || undefined,
                            };

                            const content = tweetGeneratorService.generateTweet(parsed);
                            const keyboard = {
                                inline_keyboard: [[
                                    { text: '📰 Share to Twitter', callback_data: `post_twitter:${t.signature}` },
                                    { text: '🔗 View on Solscan', url: getSolscanTxUrl(t.signature) }
                                ]]
                            };

                            await this.bot!.sendMessage(chatId, content.text, { parse_mode: 'Markdown', reply_markup: keyboard as any });
                        }

                        await this.bot!.answerCallbackQuery(callbackQuery.id);
                        return;
                    }

                    if (data === 'menu_examples') {
                        // Send sample hands-on messages (buy/sell examples)
                        const examples: ParsedTransaction[] = [
                            {
                                signature: `example-buy-${Date.now()}`,
                                type: 'BUY',
                                timestamp: new Date(),
                                slot: 0,
                                walletAddress: 'FBZmgFpb12345',
                                amountSol: 9.74,
                                amountUsd: 1948.56,
                            },
                            {
                                signature: `example-sell-${Date.now()+1}`,
                                type: 'SELL',
                                timestamp: new Date(),
                                slot: 0,
                                walletAddress: 'ASomeWallet',
                                amountSol: 120.5,
                                amountUsd: 24100,
                            }
                        ];

                        for (const ex of examples) {
                            const content = tweetGeneratorService.generateTweet(ex);
                            await this.bot!.sendMessage(chatId, content.text, { parse_mode: 'Markdown' });
                        }

                        await this.bot!.answerCallbackQuery(callbackQuery.id);
                        await this.sendMainMenu(chatId, 'Examples displayed — what would you like to do next?');
                        return;
                    }

                    if (data === 'menu_subscribe_flow') {
                        const cfg = getConfig();
                        const keyboard = {
                            inline_keyboard: [[
                                { text: `Start ${cfg.premium.trialDays}-day trial`, callback_data: `start_trial` },
                                { text: `Pay $${(cfg.premium.priceCents/100).toFixed(2)} now`, callback_data: `menu_pay` }
                            ], [{ text: 'Cancel', callback_data: 'menu_cancel' }]]
                        };

                        await this.bot!.sendMessage(chatId, `Subscribe options:`, { reply_markup: keyboard as any });
                        await this.bot!.answerCallbackQuery(callbackQuery.id);
                        return;
                    }

                    if (data === 'start_trial') {
                        const cfg = getConfig();
                        // create pending and activate immediately for trial
                        const doc = await premiumRepository.createPending(chatId, fromId);
                        await premiumRepository.activate(String(doc._id), cfg.premium.trialDays);
                         await subscriptionRepository.subscribe(chatId);
                         await this.bot!.sendMessage(chatId, `✅ Trial started for ${cfg.premium.trialDays} days. Enjoy premium features!`);
                         await this.bot!.answerCallbackQuery(callbackQuery.id);
                         // update menu
                         await this.sendMainMenu(chatId, 'Your trial is active!');
                         return;
                     }

                    if (data === 'menu_pay') {
                        const cfg = getConfig();
                        const amount = (cfg.premium.priceCents / 100).toFixed(2);
                        const wallet = cfg.premium.walletAddress || '(no wallet configured)';
                        const keyboard = { inline_keyboard: [[{ text: "I've Paid", callback_data: 'pay_ive_paid' }, { text: 'Cancel', callback_data: 'menu_cancel' }]] };
                        await this.bot!.sendMessage(chatId, `Please send ${amount} ${cfg.premium.currency} to the following address:\n\n${wallet}\n\nAfter sending, click "I've Paid" and provide the transaction signature. Admins will verify and activate your subscription.`, { reply_markup: keyboard as any });
                        await this.bot!.answerCallbackQuery(callbackQuery.id);
                        await this.sendMainMenu(chatId, 'Payment instructions shown — return here when you have paid');
                        return;
                    }

                    if (data === 'pay_ive_paid') {
                        // set pending state and ask user for tx id
                        this.pendingPayment.set(chatId, true);
                        await this.bot!.sendMessage(chatId, 'Thanks — please reply with the transaction signature (tx id).');
                        await this.bot!.answerCallbackQuery(callbackQuery.id);
                        await this.sendMainMenu(chatId, 'Awaiting your transaction signature — submit it as a message to this chat');
                        return;
                    }

                    if (data === 'menu_cancel') {
                        await this.bot!.answerCallbackQuery(callbackQuery.id, { text: 'Cancelled' } as any);
                        return;
                    }

                    // Admin approve/reject payment
                    if (data.startsWith('approve_payment:')) {
                        const id = data.split(':')[1];
                        const sub = await premiumRepository.activate(id, getConfig().premium.periodDays);
                        if (sub) {
                            // subscribe chat
                            await subscriptionRepository.subscribe(String(sub.chatId));
                            await this.bot!.sendMessage(String(sub.chatId), `✅ Your payment has been verified and your premium subscription is active until ${sub.expiresAt}`);
                            // Update the user's menu to the premium menu
                            await this.sendMainMenu(String(sub.chatId), 'Your premium subscription is active!');
                            await this.bot!.sendMessage(chatId, 'Approved and user notified');
                            // Notify admin and user of completion
                            await this.bot!.sendMessage(String(sub.chatId), 'You now have access to premium features. Use /menu to see them.');
                        }
                        await this.bot!.answerCallbackQuery(callbackQuery.id);
                        return;
                    }

                    if (data.startsWith('reject_payment:')) {
                        const id = data.split(':')[1];
                        const sub = await premiumRepository.reject(id);
                        if (sub) {
                            await this.bot!.sendMessage(String(sub.chatId), '❌ Your payment could not be verified and the subscription was rejected. Please contact support.');
                            await this.bot!.sendMessage(chatId, 'Rejected and user notified');
                            await this.sendMainMenu(String(sub.chatId), 'Your payment was rejected — you can retry or contact support');
                        }
                        await this.bot!.answerCallbackQuery(callbackQuery.id);
                        return;
                    }

                    if (data === 'menu_check_wallet') {
                        this.pendingCheckWallet.set(chatId, true);
                        await this.bot!.sendMessage(chatId, 'Send the wallet address you want to check (e.g. FBZmgFpb...)');
                        await this.bot!.answerCallbackQuery(callbackQuery.id);
                        return;
                    }

                    if (data === 'menu_manage') {
                        const sub = await premiumRepository.getActiveForChat(chatId);
                        if (sub) {
                            const expires = sub.expiresAt ? sub.expiresAt.toISOString() : 'unknown';
                            const keyboard = { inline_keyboard: [[{ text: 'Cancel Subscription', callback_data: `cancel_subscription:${sub._id}` }, { text: 'Close', callback_data: 'menu_cancel' }]] };
                            await this.bot!.sendMessage(chatId, `Your subscription is active until ${expires}`, { reply_markup: keyboard as any });
                        } else {
                            await this.bot!.sendMessage(chatId, `No active subscription found. Use /menu to subscribe or pay.`);
                        }
                        await this.bot!.answerCallbackQuery(callbackQuery.id);
                        return;
                    }

                    if (data.startsWith('cancel_subscription:')) {
                        const id = data.split(':')[1];
                        const sub = await premiumRepository.cancel(id);
                        if (sub) {
                            await subscriptionRepository.unsubscribe(String(sub.chatId));
                            await this.bot!.sendMessage(String(sub.chatId), 'Your subscription has been cancelled.');
                            await this.bot!.sendMessage(chatId, 'Subscription cancelled successfully');
                            await this.sendMainMenu(String(sub.chatId), 'Subscription cancelled — see options below');
                        }
                        await this.bot!.answerCallbackQuery(callbackQuery.id);
                        return;
                    }

                    if (data.startsWith('post_twitter:')) {
                        const signature = data.split(':')[1];
                        // Restrict posting to admin chat(s)
                        const cfg = getConfig();
                        const allowed = [cfg.telegram.chatId, ...(cfg.telegram.adminChatIds || [])].filter(Boolean).map(String);
                        if (!allowed.includes(chatId) && !allowed.includes(fromId)) {
                            await this.bot!.answerCallbackQuery(callbackQuery.id, { text: 'Not authorized to perform this action.' } as any);
                            return;
                        }

                        // Fetch transaction and post to Twitter
                        const txDoc = await transactionRepository.findBySignature(signature);
                        if (!txDoc) {
                            await this.bot!.answerCallbackQuery(callbackQuery.id, { text: 'Transaction not found' } as any);
                            return;
                        }

                        const parsed: ParsedTransaction = {
                            signature: txDoc.signature,
                            type: txDoc.type as any,
                            timestamp: txDoc.timestamp,
                            slot: 0,
                            walletAddress: txDoc.walletAddress,
                            amountSol: txDoc.amountSol,
                            amountUsd: txDoc.amountUsd,
                            tokenMint: txDoc.tokenMint || undefined,
                            tokenSymbol: txDoc.tokenSymbol || undefined,
                            alertType: txDoc.alertType || undefined,
                        };

                        if (!twitterService.isReady()) {
                            await this.bot!.answerCallbackQuery(callbackQuery.id, { text: 'Twitter posting is not ready' } as any);
                            return;
                        }

                        await this.bot!.answerCallbackQuery(callbackQuery.id, { text: 'Posting to Twitter...' } as any);
                        const tweetId = await twitterService.postWhaleAlert(parsed);
                        if (tweetId) {
                            await this.bot!.sendMessage(chatId, `✅ Posted to Twitter: https://twitter.com/i/web/status/${tweetId}`);
                        } else {
                            await this.bot!.sendMessage(chatId, '❌ Failed to post to Twitter');
                        }

                        return;
                    }
                } catch (error) {
                    logger.error('Error handling callback_query:', error);
                }
            });

            logger.info('✅ Telegram bot initialized and polling for commands');
        } catch (error) {
            logger.error('Failed to initialize Telegram bot:', error);
            this.enabled = false;
        }
    }

    async postWhaleAlert(transaction: ParsedTransaction): Promise<number | null> {
        const text = tweetGeneratorService.generateTweet(transaction).text;

        return this.limiter.schedule(async () => {
            try {
                if (this.dryRun) {
                    logger.info(`[DRY RUN] Would send Telegram message:\n${text}`);
                    return null;
                }

                if (!this.enabled || !this.bot) {
                    logger.warn('Telegram posting is disabled or bot not initialized');
                    return null;
                }

                // Determine recipients: configured chat OR all subscribed chats
                let recipients: string[] = [];

                // Try configured chat id
                if (this.chatId) {
                    recipients = [this.chatId];
                } else {
                    // Try to discover chat id from recent updates (best-effort)
                    try {
                        const discovered = await this.getConfiguredChatId();
                        if (discovered) recipients = [discovered];
                    } catch (err) {
                        // ignore - will try subscribers next
                    }

                    // If still none, use subscriptions
                    if (recipients.length === 0) {
                        recipients = await subscriptionRepository.getAllChatIds();
                    }
                }

                // If still no recipients, fallback to admin chat ids from config
                if (recipients.length === 0) {
                    const adminChatIds = getConfig().telegram.adminChatIds || [];
                    if (adminChatIds.length > 0) {
                        recipients = adminChatIds.map(String);
                        logger.info('No configured subscribers - falling back to TELEGRAM_ADMIN_CHAT_IDS');
                    }
                }

                if (recipients.length === 0) {
                    logger.warn('No Telegram recipients configured or subscribed - no message sent');
                    return null;
                }

                let firstMessageId: number | null = null;

                for (const rcpt of recipients) {
                    try {
                        const res = await this.bot.sendMessage(rcpt, text, { parse_mode: 'Markdown', disable_web_page_preview: true });
                        if (!firstMessageId) firstMessageId = res.message_id;
                        logger.info(`✅ Telegram message sent to ${rcpt} (id: ${res.message_id}) for tx ${transaction.signature}`);
                    } catch (err) {
                        logger.error(`Failed to send Telegram message to ${rcpt}:`, err);
                    }
                }

                if (firstMessageId) {
                    await transactionRepository.markAsTelegramed(transaction.signature, String(firstMessageId));
                }

                return firstMessageId;
            } catch (error) {
                logger.error('Failed to send Telegram message:', error);
                return null;
            }
        });
    }

    private async sendMainMenu(chatId: number | string, header?: string): Promise<void> {
        if (!this.bot) return;

        const isPremium = !!(await premiumRepository.getActiveForChat(String(chatId)));

        let keyboard: any;

        if (isPremium) {
            keyboard = {
                reply_markup: {
                    inline_keyboard: [
                        [
                            { text: '🕒 Recent Whales', callback_data: 'menu_recent' },
                            { text: '🐋 Status', callback_data: 'menu_status' }
                        ],
                        [
                            { text: '📊 Stats', callback_data: 'menu_stats' },
                            { text: '🔎 Check Wallet Address', callback_data: 'menu_check_wallet' }
                        ],
                        [
                            { text: '⚙️ Manage Subscription', callback_data: 'menu_manage' },
                            { text: '❓ Help', callback_data: 'menu_help' }
                        ]
                    ]
                }
            };
        } else {
            keyboard = {
                reply_markup: {
                    inline_keyboard: [
                        [
                            { text: '📩 Example Alerts', callback_data: 'menu_examples' },
                            { text: '🔔 Subscribe', callback_data: 'menu_subscribe_flow' }
                        ],
                        [
                            { text: '💳 Pay', callback_data: 'menu_pay' },
                            { text: '❌ Cancel', callback_data: 'menu_cancel' }
                        ]
                    ]
                }
            };
        }

        const text = header ? `${header}\n\nSelect an option:` : 'Select an option:';
        await this.bot.sendMessage(chatId, text, keyboard as any).catch(err => logger.error('Failed to send menu:', err));
    }

    async verifyBot(): Promise<boolean> {
        if (!this.bot) return false;
        try {
            const me = await this.bot.getMe();
            logger.info(`Telegram bot running as: @${me.username}`);
            return true;
        } catch (error) {
            logger.error('Failed to verify Telegram bot:', error);
            return false;
        }
    }

    setEnabled(enabled: boolean): void {
        this.enabled = enabled;
        logger.info(`Telegram posting ${enabled ? 'enabled' : 'disabled'}`);
    }

    isReady(): boolean {
        return this.enabled && (this.dryRun || this.bot !== null);
    }

    private async getConfiguredChatId(): Promise<string | null> {
        if (this.chatId) return this.chatId;
        if (!this.bot) return null;

        try {
            const updates = await this.bot.getUpdates();
            for (let i = updates.length - 1; i >= 0; i--) {
                const u = updates[i];
                if (u.message && u.message.chat && u.message.chat.id) {
                    const chatId = String(u.message.chat.id);
                    this.chatId = chatId;
                    logger.info(`Discovered Telegram chat ID from updates: ${chatId}`);
                    return chatId;
                }
            }
            return null;
        } catch (error) {
            logger.debug('Could not discover chat id from updates:', error);
            return null;
        }
    }
}

export const telegramService = new TelegramService();
export default telegramService;
