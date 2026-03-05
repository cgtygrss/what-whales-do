/**
 * Telegram Bot Command Handler
 * Handles all Telegram bot commands and callbacks.
 * Works in both DM and group chats.
 */

import TelegramBot from 'node-telegram-bot-api';
import {
    ITransactionRepository,
    ISubscriptionRepository,
    IWhaleRepository,
    ITweetGenerator,
    ITwitterService,
} from '../../domain/ports';
import {
    AlertPreferences,
    AppConfig,
    ParsedTransactionDTO,
    SubscriptionEntity,
    TelegramConfig,
    TransactionEntity,
} from '../../shared/types';
import {
    getSolscanTxUrl,
    getSolscanWalletUrl,
    formatUsd,
    formatSol,
    truncateAddress,
    getTransactionEmoji,
    timeAgo,
} from '../../shared/utils';
import {
    WalletInsightsReport,
    SmartMoneyTokenEntry,
} from '../../application/dto/wallet-insight.dto';
import { BuildInsightsReportUseCase } from '../../application/use-cases/build-insights-report.use-case';
import { BuildSmartMoneyUseCase } from '../../application/use-cases/build-smart-money.use-case';
import { BuildTokenReportUseCase } from '../../application/use-cases/build-token-report.use-case';
import { BuildWhaleMovesUseCase } from '../../application/use-cases/build-whale-moves.use-case';
import { BuildDumpWarningsUseCase } from '../../application/use-cases/build-dump-warnings.use-case';
import { BuildAlphaTokensUseCase } from '../../application/use-cases/build-alpha-tokens.use-case';
import logger from '../../shared/utils/logger';

/**
 * Escape HTML special characters for Telegram HTML parse mode
 */
function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

/**
 * Optional callback invoked when subscription state changes,
 * letting ApplicationService invalidate its subscriber cache.
 */
export type OnSubscriptionChange = () => void;

export class TelegramCommandHandler {
    private onSubscriptionChange: OnSubscriptionChange | null = null;
    private adminChatIds: Set<string>;
    private readonly premiumConfig: AppConfig['premium'];

    constructor(
        private readonly bot: TelegramBot,
        private readonly transactionRepository: ITransactionRepository,
        private readonly subscriptionRepository: ISubscriptionRepository,
        private readonly tweetGenerator: ITweetGenerator,
        private readonly twitterService: ITwitterService,
        private readonly buildInsightsReport: BuildInsightsReportUseCase,
        private readonly buildSmartMoney: BuildSmartMoneyUseCase,
        private readonly buildTokenReport: BuildTokenReportUseCase,
        private readonly buildWhaleMoves: BuildWhaleMovesUseCase,
        private readonly buildDumpWarnings: BuildDumpWarningsUseCase,
        private readonly buildAlphaTokens: BuildAlphaTokensUseCase,
        telegramConfig?: Pick<TelegramConfig, 'adminChatIds'>,
        premiumConfig?: AppConfig['premium'],
        private readonly whaleRepository?: IWhaleRepository,
    ) {
        this.adminChatIds = new Set(telegramConfig?.adminChatIds ?? []);
        this.premiumConfig = premiumConfig ?? {
            priceCents: 999,
            currency: 'USD',
            periodDays: 30,
            trialDays: 7,
            walletAddress: undefined,
        };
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

    // ─── Command Registration ────────────────────────────────────────

    private registerCommands(): void {
        // /start — auto-subscribe and show welcome
        this.bot.onText(/^\/start(@\w+)?$/i, async (msg) => {
            const chatId = String(msg.chat.id);
            const existing = await this.subscriptionRepository.findByChatId(chatId);

            const isPrivate = msg.chat.type === 'private';
            const name = isPrivate
                ? msg.from?.first_name || 'there'
                : msg.chat.title || 'everyone';

            const subscription = await this.subscriptionRepository.subscribe(chatId, {
                trialDays: this.premiumConfig.trialDays,
            });

            if (!existing || !existing.isActive) {
                this.onSubscriptionChange?.();
            }

            const planStatus = this.formatPlanStatusLine(subscription);
            const monthlyPrice = (this.premiumConfig.priceCents / 100).toFixed(2);

            const welcome =
                `🐋 <b>What Whales Do</b>\n\n` +
                `Hey ${escapeHtml(name)}! You're connected to high-quality whale alerts on Solana.\n\n` +
                `${planStatus}\n` +
                `💳 Single plan: <b>${monthlyPrice} ${escapeHtml(this.premiumConfig.currency)} / ${this.premiumConfig.periodDays}d</b>\n\n` +
                `You'll receive filtered, high-confidence alerts for large buys, sells, and swaps.\n\n` +
                `Use the menu below to explore. 👇`;

            await this.sendMainMenu(msg.chat.id, welcome);
        });

        // /help — command overview
        this.bot.onText(/^\/help(@\w+)?$/i, (msg) => {
            this.sendHelp(msg.chat.id);
        });

        // /status — bot health + subscriber count
        this.bot.onText(/^\/status(@\w+)?$/i, async (msg) => {
            await this.sendStatusMessage(msg.chat.id);
        });

        // /plan — user plan status and pricing
        this.bot.onText(/^\/plan(@\w+)?$/i, async (msg) => {
            await this.sendPlanStatus(msg.chat.id);
        });

        // /setmin <usd> — minimum alert size preference
        this.bot.onText(/^\/setmin(?:@\w+)?\s+(\d+(?:\.\d+)?)$/i, async (msg, match) => {
            const chatId = String(msg.chat.id);
            const parsedAmount = Number(match?.[1]);

            if (Number.isNaN(parsedAmount) || parsedAmount < 0) {
                await this.sendWithNav(msg.chat.id, '⚠️ Usage: /setmin &lt;usd_amount&gt;');
                return;
            }

            await this.ensureSubscription(chatId);
            const updated = await this.subscriptionRepository.updateAlertPreferences(chatId, {
                minAlertUsd: parsedAmount,
            });

            if (!updated) {
                await this.sendWithNav(msg.chat.id, '⚠️ Could not update preferences right now.');
                return;
            }

            await this.sendWithNav(
                msg.chat.id,
                `✅ Minimum alert amount set to <b>${formatUsd(updated.alertPreferences.minAlertUsd)}</b>.`,
                [[{ text: '⚙️ Settings', callback_data: 'nav_settings' }]],
            );
        });

        // /setquality <0-100> — minimum confidence preference
        this.bot.onText(/^\/setquality(?:@\w+)?\s+(\d{1,3})$/i, async (msg, match) => {
            const chatId = String(msg.chat.id);
            const parsedScore = Number(match?.[1]);

            if (Number.isNaN(parsedScore) || parsedScore < 0 || parsedScore > 100) {
                await this.sendWithNav(msg.chat.id, '⚠️ Usage: /setquality &lt;0-100&gt;');
                return;
            }

            await this.ensureSubscription(chatId);
            const updated = await this.subscriptionRepository.updateAlertPreferences(chatId, {
                minConfidenceScore: parsedScore,
            });

            if (!updated) {
                await this.sendWithNav(msg.chat.id, '⚠️ Could not update preferences right now.');
                return;
            }

            await this.sendWithNav(
                msg.chat.id,
                `✅ Minimum confidence score set to <b>${updated.alertPreferences.minConfidenceScore}/100</b>.`,
                [[{ text: '⚙️ Settings', callback_data: 'nav_settings' }]],
            );
        });

        // /activate <chatId> [days] — admin-only manual payment activation
        this.bot.onText(/^\/activate(?:@\w+)?\s+(-?\d+)(?:\s+(\d+))?$/i, async (msg, match) => {
            const adminChatId = String(msg.chat.id);
            if (this.adminChatIds.size > 0 && !this.adminChatIds.has(adminChatId)) {
                await this.bot.sendMessage(msg.chat.id, '⛔ Only admins can activate subscriptions.');
                return;
            }

            const targetChatId = match?.[1];
            const periodDays = match?.[2] ? Number(match[2]) : this.premiumConfig.periodDays;

            if (!targetChatId || Number.isNaN(periodDays) || periodDays <= 0) {
                await this.bot.sendMessage(msg.chat.id, '⚠️ Usage: /activate <chat_id> [days]');
                return;
            }

            const activated = await this.subscriptionRepository.activatePaidSubscription(
                targetChatId,
                periodDays
            );

            if (!activated) {
                await this.bot.sendMessage(msg.chat.id, `⚠️ Could not activate ${targetChatId}.`);
                return;
            }

            this.onSubscriptionChange?.();

            await this.bot.sendMessage(
                msg.chat.id,
                `✅ Activated ${escapeHtml(targetChatId)} for <b>${periodDays}</b> day(s).\nValid until: <b>${this.formatDateTime(activated.paidUntil)}</b>`,
                { parse_mode: 'HTML' }
            );
        });

        // /recent [N] — last N transactions (default 5, max 10)
        this.bot.onText(/^\/recent(?:@\w+)?(?:\s+(\d+))?$/i, async (msg, match) => {
            const count = Math.min(10, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 5));
            await this.sendRecentTransactions(msg.chat.id, count);
        });

        // /buys [N] — recent large buys
        this.bot.onText(/^\/buys(?:@\w+)?(?:\s+(\d+))?$/i, async (msg, match) => {
            const count = Math.min(10, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 5));
            await this.sendFilteredTransactions(msg.chat.id, 'BUY', count);
        });

        // /sells [N] — recent large sells
        this.bot.onText(/^\/sells(?:@\w+)?(?:\s+(\d+))?$/i, async (msg, match) => {
            const count = Math.min(10, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 5));
            await this.sendFilteredTransactions(msg.chat.id, 'SELL', count);
        });

        // /top [N] — biggest transactions in last 24h
        this.bot.onText(/^\/top(?:@\w+)?(?:\s+(\d+))?$/i, async (msg, match) => {
            const count = Math.min(10, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 5));
            await this.sendTopTransactions(msg.chat.id, count);
        });

        // /insights [days] — whale + profit dashboard
        this.bot.onText(/^\/insights(?:@\w+)?(?:\s+(\d+))?$/i, async (msg, match) => {
            const days = Math.min(30, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 1));
            await this.sendInsights(msg.chat.id, days);
        });

        // /whales [days] — real whale wallets
        this.bot.onText(/^\/whales(?:@\w+)?(?:\s+(\d+))?$/i, async (msg, match) => {
            const days = Math.min(30, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 1));
            await this.sendWhaleWallets(msg.chat.id, days, 7);
        });

        // /profits [days] — high-profit wallets
        this.bot.onText(/^\/profits(?:@\w+)?(?:\s+(\d+))?$/i, async (msg, match) => {
            const days = Math.min(30, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 1));
            await this.sendProfitWallets(msg.chat.id, days, 7);
        });

        // /smartmoney [days] — smart money consensus
        this.bot.onText(/^\/smartmoney(?:@\w+)?(?:\s+(\d+))?$/i, async (msg, match) => {
            const days = Math.min(30, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 1));
            await this.sendSmartMoney(msg.chat.id, days);
        });

        // /token <symbol|address> [days] — token deep dive
        this.bot.onText(/^\/token(?:@\w+)?\s+(\S+)(?:\s+(\d+))?$/i, async (msg, match) => {
            const tokenQuery = match?.[1];
            if (!tokenQuery) {
                this.sendWithNav(msg.chat.id, '⚠️ Usage: /token &lt;symbol_or_address&gt; [days]');
                return;
            }
            const days = Math.min(30, Math.max(1, match?.[2] ? parseInt(match[2], 10) : 1));
            await this.sendTokenReport(msg.chat.id, tokenQuery, days);
        });

        // /token without args — show usage
        this.bot.onText(/^\/token(@\w+)?$/i, (msg) => {
            this.sendWithNav(
                msg.chat.id,
                '⚠️ Please provide a token symbol or mint address.\n\nUsage: <code>/token &lt;symbol&gt; [days]</code>\nExample: <code>/token BONK 7</code>',
            );
        });

        // /moves [hours] — real-time whale moves
        this.bot.onText(/^\/moves(?:@\w+)?(?:\s+(\d+))?$/i, async (msg, match) => {
            const hours = Math.min(48, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 24));
            await this.sendWhaleMoves(msg.chat.id, hours);
        });

        // /dump [hours] — whale dump warnings
        this.bot.onText(/^\/dump(?:@\w+)?(?:\s+(\d+))?$/i, async (msg, match) => {
            const hours = Math.min(72, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 24));
            await this.sendDumpWarnings(msg.chat.id, hours);
        });

        // /alpha [days] — alpha token scanner
        this.bot.onText(/^\/alpha(?:@\w+)?(?:\s+(\d+))?$/i, async (msg, match) => {
            const days = Math.min(14, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 1));
            await this.sendAlphaTokens(msg.chat.id, days);
        });

        // /wallet <address> — lookup a wallet's recent transactions
        this.bot.onText(/^\/wallet(?:@\w+)?\s+([A-Za-z0-9]{32,44})$/i, async (msg, match) => {
            const address = match?.[1];
            if (!address) {
                this.sendWithNav(msg.chat.id, '⚠️ Usage: /wallet &lt;solana_address&gt;');
                return;
            }
            await this.sendWalletInfo(msg.chat.id, address);
        });

        // /wallet without address — show usage
        this.bot.onText(/^\/wallet(@\w+)?$/i, (msg) => {
            this.sendWithNav(
                msg.chat.id,
                '⚠️ Please provide a wallet address.\n\nUsage: <code>/wallet &lt;address&gt;</code>',
            );
        });

        // /subscribe
        this.bot.onText(/^\/subscribe(@\w+)?$/i, async (msg) => {
            const chatId = String(msg.chat.id);
            const subscription = await this.subscriptionRepository.subscribe(chatId, {
                trialDays: this.premiumConfig.trialDays,
            });

            this.onSubscriptionChange?.();

            const statusLine = this.formatPlanStatusLine(subscription);
            this.sendWithNav(
                msg.chat.id,
                `🔔 Subscription active.\n${statusLine}\nUse /plan to view billing status and /setquality to tune alerts.`,
                [[{ text: '⚙️ Settings', callback_data: 'nav_settings' }]],
            );
        });

        // /unsubscribe
        this.bot.onText(/^\/unsubscribe(@\w+)?$/i, async (msg) => {
            const chatId = String(msg.chat.id);
            const unsubscribed = await this.subscriptionRepository.unsubscribe(chatId);
            this.onSubscriptionChange?.();

            if (unsubscribed) {
                this.sendWithNav(
                    msg.chat.id,
                    '🔕 Unsubscribed. You won\'t receive alerts anymore.\nUse /subscribe to re-enable.',
                    [[{ text: '🔔 Re-subscribe', callback_data: 'menu_subscribe' }]],
                );
            } else {
                this.sendWithNav(msg.chat.id, 'You weren\'t subscribed.', [
                    [{ text: '🔔 Subscribe', callback_data: 'menu_subscribe' }],
                ]);
            }
        });

        // /menu
        this.bot.onText(/^\/menu(@\w+)?$/i, (msg) => {
            this.sendMainMenu(msg.chat.id);
        });
    }

    // ─── Callback Handlers ───────────────────────────────────────────

    private registerCallbackHandlers(): void {
        this.bot.on('callback_query', async (query) => {
            try {
                const data = query.data || '';
                const chatId = query.message?.chat.id;
                if (!chatId) return;

                const messageId = query.message?.message_id;

                switch (true) {
                    // ─── Navigation (edit menu in-place) ─────────
                    case data === 'nav_menu':
                        await this.sendMainMenu(chatId, undefined, messageId);
                        break;
                    case data === 'nav_activity':
                        await this.sendActivitySubMenu(chatId, messageId);
                        break;
                    case data === 'nav_whales':
                        await this.sendWhalesSubMenu(chatId, messageId);
                        break;
                    case data === 'nav_analytics':
                        await this.sendAnalyticsSubMenu(chatId, messageId);
                        break;
                    case data === 'nav_settings':
                        await this.sendSettingsSubMenu(chatId, messageId);
                        break;
                    case data === 'nav_help':
                        await this.sendHelp(chatId);
                        break;

                    // ─── Data commands (send new message) ────────
                    case data === 'menu_status':
                        await this.sendStatusMessage(chatId);
                        break;
                    case data === 'menu_plan':
                        await this.sendPlanStatus(chatId);
                        break;
                    case data === 'menu_recent':
                        await this.sendRecentTransactions(chatId, 5);
                        break;
                    case data === 'menu_buys':
                        await this.sendFilteredTransactions(chatId, 'BUY', 5);
                        break;
                    case data === 'menu_sells':
                        await this.sendFilteredTransactions(chatId, 'SELL', 5);
                        break;
                    case data === 'menu_top':
                        await this.sendTopTransactions(chatId, 5);
                        break;
                    case data === 'menu_insights':
                        await this.sendInsights(chatId, 1);
                        break;
                    case data === 'menu_whales':
                        await this.sendWhaleWallets(chatId, 1, 7);
                        break;
                    case data === 'menu_profits':
                        await this.sendProfitWallets(chatId, 1, 7);
                        break;
                    case data === 'menu_smartmoney':
                        await this.sendSmartMoney(chatId, 1);
                        break;
                    case data === 'menu_moves':
                        await this.sendWhaleMoves(chatId, 24);
                        break;
                    case data === 'menu_dump':
                        await this.sendDumpWarnings(chatId, 24);
                        break;
                    case data === 'menu_alpha':
                        await this.sendAlphaTokens(chatId, 1);
                        break;
                    case data === 'menu_subscribe':
                        await this.handleSubscribeCallback(chatId);
                        break;
                    case data === 'menu_unsubscribe':
                        await this.handleUnsubscribeCallback(chatId);
                        break;
                    case data.startsWith('post_twitter:'): {
                        const chatIdStr = String(chatId);
                        if (this.adminChatIds.size > 0 && !this.adminChatIds.has(chatIdStr)) {
                            await this.bot.answerCallbackQuery(query.id, { text: '⛔ Only admins can post tweets' });
                            return;
                        }
                        await this.handlePostTwitterCallback(data, chatId);
                        break;
                    }
                }

                await this.bot.answerCallbackQuery(query.id);
            } catch (error) {
                logger.error('Error handling callback:', error);
            }
        });
    }

    // ─── Navigation Helpers ──────────────────────────────────────────

    /**
     * Send a message with contextual navigation buttons and a persistent "Menu" button.
     */
    private async sendWithNav(
        chatId: number,
        text: string,
        contextButtons?: TelegramBot.InlineKeyboardButton[][],
        extraOpts?: Partial<TelegramBot.SendMessageOptions>,
    ): Promise<void> {
        const menuRow: TelegramBot.InlineKeyboardButton[] = [
            { text: '🏠 Menu', callback_data: 'nav_menu' },
        ];
        const keyboard = {
            inline_keyboard: [
                ...(contextButtons ?? []),
                menuRow,
            ],
        };
        await this.bot.sendMessage(chatId, text, {
            parse_mode: 'HTML',
            disable_web_page_preview: true,
            ...extraOpts,
            reply_markup: keyboard as any,
        });
    }

    /**
     * Edit an existing message in place (for menu/sub-menu navigation),
     * falling back to a new message if the edit fails.
     */
    private async editOrSendMenu(
        chatId: number,
        messageId: number | undefined,
        text: string,
        keyboard: TelegramBot.InlineKeyboardMarkup,
    ): Promise<void> {
        if (messageId) {
            try {
                await this.bot.editMessageText(text, {
                    chat_id: chatId,
                    message_id: messageId,
                    parse_mode: 'HTML',
                    reply_markup: keyboard as any,
                });
                return;
            } catch {
                // Fall through to sendMessage if edit fails
            }
        }
        await this.bot.sendMessage(chatId, text, {
            parse_mode: 'HTML',
            reply_markup: keyboard as any,
        });
    }

    /**
     * Send a loading placeholder, run a slow task, then replace the
     * placeholder with the real content. Gives instant feedback.
     */
    private async withLoadingMessage<T>(
        chatId: number,
        loadingText: string,
        task: () => Promise<T>,
        renderResult: (result: T, editMsg: (text: string, opts?: { reply_markup?: TelegramBot.InlineKeyboardMarkup }) => Promise<void>) => Promise<void>,
    ): Promise<void> {
        const loadingMsg = await this.bot.sendMessage(chatId, loadingText, { parse_mode: 'HTML' });
        const msgId = loadingMsg.message_id;

        const result = await task();

        const editMsg = async (text: string, opts?: { reply_markup?: TelegramBot.InlineKeyboardMarkup }): Promise<void> => {
            try {
                await this.bot.editMessageText(text, {
                    chat_id: chatId,
                    message_id: msgId,
                    parse_mode: 'HTML',
                    disable_web_page_preview: true,
                    ...(opts?.reply_markup ? { reply_markup: opts.reply_markup } : {}),
                });
            } catch {
                // If edit fails (message too old, etc.), send a new message
                await this.bot.sendMessage(chatId, text, {
                    parse_mode: 'HTML',
                    disable_web_page_preview: true,
                    ...(opts?.reply_markup ? { reply_markup: opts.reply_markup } : {}),
                });
            }
        };

        await renderResult(result, editMsg);
    }

    // ─── Interactive Menu ────────────────────────────────────────────

    private async sendMainMenu(chatId: number, title?: string, messageId?: number): Promise<void> {
        const isSubscribed = await this.subscriptionRepository.isSubscribed(String(chatId));

        const text = title || '🐋 <b>What Whales Do</b>\n\nSelect a category to explore:';
        const keyboard: TelegramBot.InlineKeyboardMarkup = {
            inline_keyboard: [
                [
                    { text: '📊 Activity', callback_data: 'nav_activity' },
                    { text: '🐋 Whales', callback_data: 'nav_whales' },
                ],
                [
                    { text: '🧠 Analytics', callback_data: 'nav_analytics' },
                    { text: '⚙️ Settings', callback_data: 'nav_settings' },
                ],
                [
                    { text: '📈 Status', callback_data: 'menu_status' },
                    { text: '❓ Help', callback_data: 'nav_help' },
                ],
                [
                    isSubscribed
                        ? { text: '🔕 Unsubscribe', callback_data: 'menu_unsubscribe' }
                        : { text: '🔔 Subscribe', callback_data: 'menu_subscribe' },
                ],
            ],
        };

        await this.editOrSendMenu(chatId, messageId, text, keyboard);
    }

    // ─── Sub-Menus ───────────────────────────────────────────────────

    private async sendActivitySubMenu(chatId: number, messageId?: number): Promise<void> {
        const text =
            '📊 <b>Activity</b>\n\n' +
            'View recent trading activity:';
        const keyboard: TelegramBot.InlineKeyboardMarkup = {
            inline_keyboard: [
                [
                    { text: '🟢 Recent Buys', callback_data: 'menu_buys' },
                    { text: '🔴 Recent Sells', callback_data: 'menu_sells' },
                ],
                [
                    { text: '📋 All Recent', callback_data: 'menu_recent' },
                    { text: '🏆 Top (24h)', callback_data: 'menu_top' },
                ],
                [{ text: '◀️ Back', callback_data: 'nav_menu' }],
            ],
        };
        await this.editOrSendMenu(chatId, messageId, text, keyboard);
    }

    private async sendWhalesSubMenu(chatId: number, messageId?: number): Promise<void> {
        const text =
            '🐋 <b>Whale Intelligence</b>\n\n' +
            'Explore whale wallets and movements:';
        const keyboard: TelegramBot.InlineKeyboardMarkup = {
            inline_keyboard: [
                [
                    { text: '🐋 Whale Wallets', callback_data: 'menu_whales' },
                    { text: '🌊 Whale Moves', callback_data: 'menu_moves' },
                ],
                [
                    { text: '💸 Profit Wallets', callback_data: 'menu_profits' },
                ],
                [{ text: '◀️ Back', callback_data: 'nav_menu' }],
            ],
        };
        await this.editOrSendMenu(chatId, messageId, text, keyboard);
    }

    private async sendAnalyticsSubMenu(chatId: number, messageId?: number): Promise<void> {
        const text =
            '🧠 <b>Analytics</b>\n\n' +
            'Deep analysis, alpha signals, and risk warnings:';
        const keyboard: TelegramBot.InlineKeyboardMarkup = {
            inline_keyboard: [
                [
                    { text: '🧠 Insights', callback_data: 'menu_insights' },
                    { text: '🧬 Smart Money', callback_data: 'menu_smartmoney' },
                ],
                [
                    { text: '🔬 Alpha Scanner', callback_data: 'menu_alpha' },
                    { text: '⚠️ Dump Warnings', callback_data: 'menu_dump' },
                ],
                [{ text: '◀️ Back', callback_data: 'nav_menu' }],
            ],
        };
        await this.editOrSendMenu(chatId, messageId, text, keyboard);
    }

    private async sendSettingsSubMenu(chatId: number, messageId?: number): Promise<void> {
        const isSubscribed = await this.subscriptionRepository.isSubscribed(String(chatId));
        const text =
            '⚙️ <b>Settings</b>\n\n' +
            'Manage your subscription and preferences:';
        const keyboard: TelegramBot.InlineKeyboardMarkup = {
            inline_keyboard: [
                [
                    { text: '💳 My Plan', callback_data: 'menu_plan' },
                ],
                [
                    isSubscribed
                        ? { text: '🔕 Unsubscribe', callback_data: 'menu_unsubscribe' }
                        : { text: '🔔 Subscribe', callback_data: 'menu_subscribe' },
                ],
                [{ text: '◀️ Back', callback_data: 'nav_menu' }],
            ],
        };
        await this.editOrSendMenu(chatId, messageId, text, keyboard);
    }

    // ─── Help ─────────────────────────────────────────────────────────

    private async sendHelp(chatId: number): Promise<void> {
        const helpText =
            `🐋 <b>What Whales Do</b> — Command Reference\n\n` +
            `<b>Alerts</b>\n` +
            `/subscribe — Subscribe to whale alerts\n` +
            `/unsubscribe — Stop receiving alerts\n\n` +
            `<b>Plan &amp; Preferences</b>\n` +
            `/plan — Show your plan access and trial/payment status\n` +
            `/setmin &lt;usd&gt; — Minimum alert size for your chat\n` +
            `/setquality &lt;0-100&gt; — Minimum confidence score\n\n` +
            `<b>Explore</b>\n` +
            `/recent — Last 5 large transactions\n` +
            `/buys — Recent large buys\n` +
            `/sells — Recent large sells\n` +
            `/top — Top 5 biggest transactions (24h)\n` +
            `/insights [days] — Whale + profit dashboard\n` +
            `/whales [days] — Real whale wallets (bot-filtered)\n` +
            `/profits [days] — High-profit wallets\n` +
            `/wallet &lt;address&gt; — Lookup a wallet's history\n\n` +
            `<b>Advanced Reports</b>\n` +
            `/smartmoney [days] — Smart money consensus\n` +
            `/token &lt;symbol&gt; [days] — Token deep dive\n` +
            `/moves [hours] — Real-time whale moves\n` +
            `/dump [hours] — Whale dump warnings\n` +
            `/alpha [days] — Alpha token scanner\n\n` +
            `<b>Info</b>\n` +
            `/status — Bot uptime &amp; stats\n` +
            `/menu — Interactive menu\n` +
            `/help — This message\n\n` +
            `<i>Tip: Use /menu to navigate interactively.</i>`;

        await this.sendWithNav(chatId, helpText, [
            [
                { text: '📊 Activity', callback_data: 'nav_activity' },
                { text: '🐋 Whales', callback_data: 'nav_whales' },
                { text: '🧠 Analytics', callback_data: 'nav_analytics' },
            ],
        ]);
    }

    // ─── Message Builders ────────────────────────────────────────────

    private async sendStatusMessage(chatId: number): Promise<void> {
        const uptime = process.uptime();
        const days = Math.floor(uptime / 86400);
        const hours = Math.floor((uptime % 86400) / 3600);
        const mins = Math.floor((uptime % 3600) / 60);
        const uptimeStr = days > 0 ? `${days}d ${hours}h ${mins}m` : `${hours}h ${mins}m`;

        const stats = await this.transactionRepository.getStats();
        const subs = await this.subscriptionRepository.findAllActive();
        const eligibleSubs = subs.filter((sub) => this.hasAlertAccess(sub));
        const userSubscription = await this.subscriptionRepository.findByChatId(String(chatId));
        const planLine = this.formatPlanStatusLine(userSubscription);

        const text =
            `📊 <b>Bot Status</b>\n\n` +
            `⏱  Uptime: <b>${uptimeStr}</b>\n` +
            `📦  Transactions tracked: <b>${stats.total}</b>\n` +
            `🐋  Whale transactions: <b>${stats.whaleTransactions}</b>\n` +
            `📰  Tweets posted: <b>${stats.tweeted}</b>\n` +
            `👥  Active chats: <b>${subs.length}</b>\n` +
            `🎯  Alert-eligible chats: <b>${eligibleSubs.length}</b>\n\n` +
            `${planLine}`;

        await this.sendWithNav(chatId, text, [
            [
                { text: '📊 Activity', callback_data: 'nav_activity' },
                { text: '🐋 Whales', callback_data: 'nav_whales' },
                { text: '🧠 Analytics', callback_data: 'nav_analytics' },
            ],
        ]);
    }

    private hasAlertAccess(subscription: SubscriptionEntity | null | undefined): boolean {
        if (!subscription || !subscription.isActive) {
            return false;
        }

        const now = Date.now();
        const paidActive =
            subscription.isPaid
            && !!subscription.paidUntil
            && subscription.paidUntil.getTime() > now;
        const trialActive =
            !!subscription.trialEndsAt
            && subscription.trialEndsAt.getTime() > now;

        return paidActive || trialActive;
    }

    private getEffectivePreferences(subscription: SubscriptionEntity | null | undefined): AlertPreferences {
        return {
            minAlertUsd: 5000,
            minConfidenceScore: 60,
            allowedAlertTypes: ['WHALE', 'HIGH_VALUE'],
            allowedTransactionTypes: ['BUY', 'SELL', 'SWAP'],
            ...(subscription?.alertPreferences ?? {}),
        };
    }

    private formatDateTime(date?: Date): string {
        if (!date) {
            return '—';
        }
        return date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    }

    private getRemainingDays(date?: Date): number {
        if (!date) {
            return 0;
        }

        const diff = date.getTime() - Date.now();
        if (diff <= 0) {
            return 0;
        }

        return Math.ceil(diff / (24 * 60 * 60 * 1000));
    }

    private formatPlanStatusLine(subscription: SubscriptionEntity | null | undefined): string {
        if (!subscription || !subscription.isActive) {
            return '🔔 <b>Status:</b> Not subscribed';
        }

        if (subscription.isPaid && subscription.paidUntil && subscription.paidUntil > new Date()) {
            const remaining = this.getRemainingDays(subscription.paidUntil);
            return `💳 <b>Plan:</b> STANDARD (paid, ${remaining} day(s) left)`;
        }

        if (subscription.trialEndsAt && subscription.trialEndsAt > new Date()) {
            const remaining = this.getRemainingDays(subscription.trialEndsAt);
            return `🆓 <b>Plan:</b> Trial (${remaining} day(s) left)`;
        }

        return '⚠️ <b>Plan:</b> Access expired. Use /plan for payment instructions.';
    }

    private async ensureSubscription(chatId: string): Promise<SubscriptionEntity> {
        const existing = await this.subscriptionRepository.findByChatId(chatId);
        if (existing) {
            return existing;
        }

        const created = await this.subscriptionRepository.subscribe(chatId, {
            trialDays: this.premiumConfig.trialDays,
        });
        this.onSubscriptionChange?.();
        return created;
    }

    private async sendPlanStatus(chatId: number): Promise<void> {
        const chatIdStr = String(chatId);
        const subscription = await this.subscriptionRepository.findByChatId(chatIdStr);

        if (!subscription) {
            const monthlyPrice = (this.premiumConfig.priceCents / 100).toFixed(2);
            await this.sendWithNav(
                chatId,
                `💳 <b>Single Plan</b>\n\n` +
                `Price: <b>${monthlyPrice} ${escapeHtml(this.premiumConfig.currency)}</b> every <b>${this.premiumConfig.periodDays} days</b>\n` +
                `Trial: <b>${this.premiumConfig.trialDays} days</b>\n\n` +
                `Use /subscribe to start your trial.`,
                [[{ text: '⚙️ Settings', callback_data: 'nav_settings' }]],
            );
            return;
        }

        const preferences = this.getEffectivePreferences(subscription);
        const monthlyPrice = (this.premiumConfig.priceCents / 100).toFixed(2);
        const paymentHint = this.premiumConfig.walletAddress
            ? `Payment wallet: <code>${escapeHtml(this.premiumConfig.walletAddress)}</code>\n`
            : '';

        const text =
            `💳 <b>Your Plan</b>\n\n` +
            `${this.formatPlanStatusLine(subscription)}\n` +
            `Plan price: <b>${monthlyPrice} ${escapeHtml(this.premiumConfig.currency)}</b> / ${this.premiumConfig.periodDays}d\n` +
            `Paid until: <b>${this.formatDateTime(subscription.paidUntil)}</b>\n` +
            `Trial until: <b>${this.formatDateTime(subscription.trialEndsAt)}</b>\n` +
            `Last payment: <b>${this.formatDateTime(subscription.lastPaymentAt)}</b>\n\n` +
            `<b>Your Alert Preferences</b>\n` +
            `• Min size: <b>${formatUsd(preferences.minAlertUsd)}</b>\n` +
            `• Min confidence: <b>${preferences.minConfidenceScore}/100</b>\n` +
            `• Tx types: <b>${preferences.allowedTransactionTypes.join(', ')}</b>\n` +
            `• Alert types: <b>${preferences.allowedAlertTypes.join(', ')}</b>\n\n` +
            `${paymentHint}` +
            `Use /setmin and /setquality to customize signal quality.`;

        await this.sendWithNav(chatId, text, [
            [{ text: '⚙️ Settings', callback_data: 'nav_settings' }],
        ]);
    }

    private async sendRecentTransactions(chatId: number, count: number): Promise<void> {
        const txs = await this.transactionRepository.getRecent(count);

        if (txs.length === 0) {
            await this.sendWithNav(chatId, 'No transactions recorded yet.');
            return;
        }

        const header = `📋 <b>Last ${txs.length} Transaction${txs.length > 1 ? 's' : ''}</b>\n`;
        const lines = txs.map((t) => this.formatTransactionLine(t));
        await this.sendWithNav(chatId, header + '\n' + lines.join('\n\n'), [
            [
                { text: '🟢 Buys', callback_data: 'menu_buys' },
                { text: '🔴 Sells', callback_data: 'menu_sells' },
                { text: '🏆 Top', callback_data: 'menu_top' },
            ],
        ]);
    }

    private async sendFilteredTransactions(chatId: number, type: 'BUY' | 'SELL', count: number): Promise<void> {
        const filtered = await this.transactionRepository.getRecentByType(type, count);

        if (filtered.length === 0) {
            const emoji = type === 'BUY' ? '🟢' : '🔴';
            await this.sendWithNav(chatId, `${emoji} No recent ${type.toLowerCase()}s found.`);
            return;
        }

        const emoji = type === 'BUY' ? '🟢' : '🔴';
        const header = `${emoji} <b>Recent Large ${type === 'BUY' ? 'Buys' : 'Sells'}</b>\n`;
        const lines = filtered.map((t) => this.formatTransactionLine(t));
        const navButtons = type === 'BUY'
            ? [{ text: '🔴 Sells', callback_data: 'menu_sells' }, { text: '🏆 Top', callback_data: 'menu_top' }, { text: '📋 Recent', callback_data: 'menu_recent' }]
            : [{ text: '🟢 Buys', callback_data: 'menu_buys' }, { text: '🏆 Top', callback_data: 'menu_top' }, { text: '📋 Recent', callback_data: 'menu_recent' }];
        await this.sendWithNav(chatId, header + '\n' + lines.join('\n\n'), [navButtons]);
    }

    private async sendTopTransactions(chatId: number, count: number): Promise<void> {
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const txs = await this.transactionRepository.getWhaleTransactions(since);
        const sorted = txs.sort((a, b) => b.amountUsd - a.amountUsd).slice(0, count);

        if (sorted.length === 0) {
            await this.sendWithNav(chatId, '🏆 No large transactions in the last 24 hours.');
            return;
        }

        const header = `🏆 <b>Top ${sorted.length} Transactions (24h)</b>\n`;
        const lines = sorted.map((t, i) => {
            const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `#${i + 1}`;
            return `${medal} ${this.formatTransactionLine(t)}`;
        });
        await this.sendWithNav(chatId, header + '\n' + lines.join('\n\n'), [
            [
                { text: '🟢 Buys', callback_data: 'menu_buys' },
                { text: '🔴 Sells', callback_data: 'menu_sells' },
                { text: '📋 Recent', callback_data: 'menu_recent' },
            ],
        ]);
    }

    private async sendInsights(chatId: number, days: number): Promise<void> {
        await this.withLoadingMessage(
            chatId,
            `⏳ <b>Building insights report (${days}d)...</b>`,
            () => this.buildInsightsReport.execute({ days, topN: 5, maxTransactions: 7000 }),
            async (report, editMsg) => {

        if (report.scannedTransactions === 0) {
            await editMsg(
                `🧠 No data in the last ${days} day(s). Try again later after more transactions are collected.`
            );
            return;
        }

        const botSharePct = report.scannedWallets > 0
            ? (report.likelyBots / report.scannedWallets) * 100
            : 0;
        const dataSpanHours = this.getDataSpanHours(report);
        const quality = this.calculateInsightsQuality(report, botSharePct);
        const marketRegime = this.classifyMarketRegime(report);

        const summaryTable = this.formatInsightsTable(
            ['Metric', 'Value'],
            [
                ['Tx scanned', report.scannedTransactions.toString()],
                ['Wallets analyzed', report.scannedWallets.toString()],
                ['Likely bots', `${report.likelyBots} (${botSharePct.toFixed(0)}%)`],
                ['Real whales', report.realWhaleCount.toString()],
                ['Profit wallets', report.highProfitWalletCount.toString()],
                ['Profitable tokens', report.profitableTokenCount.toString()],
                ['Net flow', formatUsd(report.netFlowUsd)],
                ['Buy flow', formatUsd(report.buyFlowUsd)],
                ['Sell flow', formatUsd(report.sellFlowUsd)],
            ]
        );

        const qualityTable = this.formatInsightsTable(
            ['Quality', 'Value'],
            [
                ['Confidence', `${quality.score}/100 (${quality.label})`],
                ['Market regime', marketRegime],
                ['Data span', dataSpanHours > 0 ? `${dataSpanHours.toFixed(1)}h` : 'n/a'],
                ['Sample cap', report.sampledAtLimit ? `Hit (${report.scannedTransactions})` : 'Not hit'],
            ]
        );

        const whalesRows = report.topWhales.slice(0, 3).map((row, index) => [
            `${index + 1}`,
            truncateAddress(row.walletAddress, 4),
            formatUsd(row.totalVolumeUsd),
            formatUsd(row.avgTxUsd),
            `${row.whaleScore}`,
        ]);

        const profitsRows = report.topProfitWallets.slice(0, 3).map((row, index) => [
            `${index + 1}`,
            truncateAddress(row.walletAddress, 4),
            formatUsd(row.realizedPnlUsd),
            `${row.realizedRoiPct.toFixed(1)}%`,
            `${(row.winRate * 100).toFixed(0)}%`,
        ]);

        const tokenRows = report.topProfitTokens.slice(0, 3).map((token, index) => [
            `${index + 1}`,
            token.symbol || truncateAddress(token.mint, 4),
            formatUsd(token.realizedPnlUsd),
            token.walletCount.toString(),
        ]);

        const whalesTable = whalesRows.length > 0
            ? this.formatInsightsTable(['#', 'Wallet', 'Volume', 'AvgTx', 'Score'], whalesRows)
            : 'No qualifying whale wallets yet.';

        const profitsTable = profitsRows.length > 0
            ? this.formatInsightsTable(['#', 'Wallet', 'PnL', 'ROI', 'Win'], profitsRows)
            : 'No qualifying profit wallets yet.';

        const tokensTable = tokenRows.length > 0
            ? this.formatInsightsTable(['#', 'Token', 'RealizedPnL', 'Wallets'], tokenRows)
            : 'No token-level realized PnL yet.';

        const notes = this.buildInsightsReadout(report, botSharePct, quality.score, quality.label, marketRegime);

        const text =
            `🧠 <b>Smart Wallet Insights (${report.periodDays}d)</b>\n\n` +
            `<pre>${escapeHtml(summaryTable)}</pre>\n` +
            `<pre>${escapeHtml(qualityTable)}</pre>\n` +
            `<pre>${escapeHtml(this.buildFlowVisualization(report))}</pre>\n\n` +
            `<b>Top Real Whales</b>\n<pre>${escapeHtml(whalesTable)}</pre>\n\n` +
            `<b>Top Profit Wallets</b>\n<pre>${escapeHtml(profitsTable)}</pre>\n\n` +
            `<b>Top Profit Tokens</b>\n<pre>${escapeHtml(tokensTable)}</pre>\n\n` +
            `<b>Actionable Readout</b>\n${notes.join('\n')}\n• Educational only, not financial advice.`;

        await this.sendWithNav(chatId, text, [
            [
                { text: '🧬 Smart Money', callback_data: 'menu_smartmoney' },
                { text: '🔬 Alpha', callback_data: 'menu_alpha' },
                { text: '🐋 Whales', callback_data: 'menu_whales' },
            ],
        ]);
        }); // end withLoadingMessage
    }

    private async sendWhaleWallets(chatId: number, days: number, count: number): Promise<void> {
        await this.withLoadingMessage(
            chatId,
            `⏳ <b>Scanning whale wallets (${days}d)...</b>`,
            () => this.buildInsightsReport.execute({ days, topN: count, maxTransactions: 7000 }),
            async (report, editMsg) => {

        if (report.topWhales.length === 0) {
            await editMsg(
                `🐋 No qualifying real whale wallets found in the last ${days} day(s).`
            );
            return;
        }

        // Enrich with on-chain whale intelligence from the whale repository
        const addresses = report.topWhales.map(r => r.walletAddress);
        const whaleMap = this.whaleRepository
            ? await this.whaleRepository.findByAddresses(addresses)
            : new Map<string, import('../../shared/types').WhaleEntity>();

        const behaviorEmoji: Record<string, string> = {
            accumulator: '📥',
            distributor: '📤',
            flipper: '⚡',
            'diamond-hands': '💎',
            mixed: '🔀',
        };

        const lines = report.topWhales.map((row, i) => {
            const whale = whaleMap.get(row.walletAddress);
            const verified = whale?.isVerifiedWhale ? '✅' : '❓';
            const tag = whale?.behaviorTag
                ? `${behaviorEmoji[whale.behaviorTag] ?? ''} ${whale.behaviorTag}`
                : '';
            const pnl = whale?.realizedPnlUsd != null
                ? `${whale.realizedPnlUsd >= 0 ? '+' : ''}${formatUsd(whale.realizedPnlUsd)}`
                : '';
            const winPct = whale?.winRate != null ? `${(whale.winRate * 100).toFixed(0)}%` : '';

            return (
                `<b>${i + 1}. ${verified} ${escapeHtml(truncateAddress(row.walletAddress, 4))}</b>\n` +
                `   Volume: <b>${formatUsd(row.totalVolumeUsd)}</b>  |  Score: <b>${row.whaleScore}</b>  |  Bot: ${row.botScore}\n` +
                (tag || pnl
                    ? `   ${tag}${pnl ? `  PnL: <b>${pnl}</b>` : ''}${winPct ? `  Win: ${winPct}` : ''}\n`
                    : '')
            );
        });

        const verifiedCount = [...whaleMap.values()].filter(w => w.isVerifiedWhale).length;

        const text =
            `🐋 <b>Real Whale Wallets (${report.periodDays}d)</b>\n` +
            `<i>Bot-filtered wallets ranked by whale quality score.</i>\n` +
            `<i>✅ Verified: ${verifiedCount}/${report.topWhales.length} — ❓ = unverified or new</i>\n\n` +
            lines.join('\n');

        await this.sendWithNav(chatId, text, [
            [
                { text: '💸 Profits', callback_data: 'menu_profits' },
                { text: '🌊 Moves', callback_data: 'menu_moves' },
                { text: '🧠 Insights', callback_data: 'menu_insights' },
            ],
        ]);
        }); // end withLoadingMessage
    }

    private async sendProfitWallets(chatId: number, days: number, count: number): Promise<void> {
        await this.withLoadingMessage(
            chatId,
            `⏳ <b>Analyzing profit wallets (${days}d)...</b>`,
            () => this.buildInsightsReport.execute({ days, topN: count, maxTransactions: 7000 }),
            async (report, editMsg) => {

        if (report.topProfitWallets.length === 0) {
            await editMsg(
                `💸 No qualifying high-profit wallets found in the last ${days} day(s).`
            );
            return;
        }

        const table = this.formatInsightsTable(
            ['#', 'Wallet', 'PnL', 'ROI', 'Win', 'Trades'],
            report.topProfitWallets.map((row, index) => [
                `${index + 1}`,
                truncateAddress(row.walletAddress, 4),
                formatUsd(row.realizedPnlUsd),
                `${row.realizedRoiPct.toFixed(1)}%`,
                `${(row.winRate * 100).toFixed(0)}%`,
                `${row.closedTrades}`,
            ])
        );

        const text =
            `💸 <b>High-Profit Wallets (${report.periodDays}d)</b>\n` +
            `<i>Realized PnL leaderboard (bot-filtered).</i>\n\n` +
            `<pre>${escapeHtml(table)}</pre>\n` +
            `<i>Realized PnL is estimated from tracked SOL-paired swaps only.</i>`;

        await this.sendWithNav(chatId, text, [
            [
                { text: '🐋 Whales', callback_data: 'menu_whales' },
                { text: '🌊 Moves', callback_data: 'menu_moves' },
                { text: '🧠 Insights', callback_data: 'menu_insights' },
            ],
        ]);
        }); // end withLoadingMessage
    }

    // ─── Smart Money Consensus ──────────────────────────────────────

    private async sendSmartMoney(chatId: number, days: number): Promise<void> {
        await this.withLoadingMessage(
            chatId,
            `⏳ <b>Analyzing smart money consensus (${days}d)...</b>`,
            () => this.buildSmartMoney.execute({ days, topN: 10, maxTransactions: 7000 }),
            async (report, editMsg) => {

        if (report.tokens.length === 0) {
            await editMsg(
                `🧬 No smart money consensus found in the last ${days} day(s).\n` +
                `<i>Need at least 2 profitable non-bot wallets converging on the same token.</i>`,
            );
            return;
        }

        const convictionEmoji = (c: SmartMoneyTokenEntry['conviction']): string => {
            switch (c) {
                case 'STRONG_BUY': return '🟢🟢';
                case 'BUY': return '🟢';
                case 'NEUTRAL': return '⚪';
                case 'SELL': return '🔴';
                case 'STRONG_SELL': return '🔴🔴';
            }
        };

        const tokenLines = report.tokens.map((t, i) => {
            const symbol = t.symbol ? escapeHtml(t.symbol) : truncateAddress(t.mint, 4);
            const netDir = t.netFlowUsd >= 0 ? '+' : '';
            const avgPnl = t.avgSmartWalletPnl >= 0 ? '+' : '';
            return (
                `${i + 1}. <b>${symbol}</b>  ${convictionEmoji(t.conviction)} ${t.conviction.replace('_', ' ')}\n` +
                `   Smart wallets: <b>${t.smartWalletCount}</b>  ·  Net: <b>${netDir}${formatUsd(t.netFlowUsd)}</b>\n` +
                `   Buy: ${formatUsd(t.totalBuyVolumeUsd)}  ·  Sell: ${formatUsd(t.totalSellVolumeUsd)}\n` +
                `   Avg PnL/wallet: <b>${avgPnl}${formatUsd(t.avgSmartWalletPnl)}</b>`
            );
        });

        const text =
            `🧬 <b>Smart Money Consensus (${report.periodDays}d)</b>\n` +
            `<i>What profitable wallets are converging on.</i>\n\n` +
            `Smart wallets found: <b>${report.smartWalletsUsed}</b>\n` +
            `Tokens analyzed: <b>${report.tokensAnalyzed}</b>\n\n` +
            tokenLines.join('\n\n') +
            `\n\n<i>Conviction: buy/sell flow ratio among smart wallets. Not financial advice.</i>`;

        await this.sendWithNav(chatId, text, [
            [
                { text: '🧠 Insights', callback_data: 'menu_insights' },
                { text: '🔬 Alpha', callback_data: 'menu_alpha' },
                { text: '🐋 Whales', callback_data: 'menu_whales' },
            ],
        ]);
        }); // end withLoadingMessage
    }

    // ─── Token Deep Dive ────────────────────────────────────────────

    private async sendTokenReport(chatId: number, tokenQuery: string, days: number): Promise<void> {
        await this.withLoadingMessage(
            chatId,
            `⏳ <b>Analyzing token: ${escapeHtml(tokenQuery)} (${days}d)...</b>`,
            () => this.buildTokenReport.execute({ tokenQuery, days, topN: 5, maxTransactions: 7000 }),
            async (report, editMsg) => {

        if (!report) {
            await editMsg(
                `🔎 No tracked activity found for <b>${escapeHtml(tokenQuery)}</b> in the last ${days} day(s).\n` +
                `<i>Try a different symbol or token address.</i>`,
            );
            return;
        }

        const sym = report.symbol ? escapeHtml(report.symbol) : truncateAddress(report.mint, 6);
        const bsRatio = report.buyToSellRatio === Infinity
            ? '∞ (buy only)'
            : report.buyToSellRatio.toFixed(2);

        const netDir = report.netFlowUsd >= 0 ? '🟢' : '🔴';
        const netSign = report.netFlowUsd >= 0 ? '+' : '';

        const summaryTable = this.formatInsightsTable(
            ['Metric', 'Value'],
            [
                ['Total volume', formatUsd(report.totalVolumeUsd)],
                ['Buy volume', formatUsd(report.buyVolumeUsd)],
                ['Sell volume', formatUsd(report.sellVolumeUsd)],
                ['Net flow', `${netSign}${formatUsd(report.netFlowUsd)}`],
                ['Buy/Sell ratio', bsRatio],
                ['Transactions', report.totalTransactions.toString()],
                ['Unique wallets', report.uniqueWallets.toString()],
                ['Whale wallets', report.whaleWalletCount.toString()],
                ['Avg tx size', formatUsd(report.avgTxSizeUsd)],
                ['Largest tx', formatUsd(report.largestTxUsd)],
            ]
        );

        const walletLines = report.topWallets.map((w, i) => {
            const addr = truncateAddress(w.walletAddress, 4);
            const badges = [
                w.isWhale ? '🐋' : '',
                w.isProfitable ? '💰' : '',
            ].filter(Boolean).join('');
            const wNet = w.netFlowUsd >= 0 ? '+' : '';
            return `${i + 1}. <code>${escapeHtml(addr)}</code> ${badges}\n` +
                `   Buy: ${formatUsd(w.buyVolumeUsd)}  Sell: ${formatUsd(w.sellVolumeUsd)}  Net: <b>${wNet}${formatUsd(w.netFlowUsd)}</b>  (${w.txCount} txs)`;
        });

        const walletsSection = walletLines.length > 0
            ? walletLines.join('\n')
            : 'No wallet data available.';

        const text =
            `🔎 <b>Token: ${sym}</b>\n` +
            `<code>${escapeHtml(report.mint)}</code>\n` +
            `<i>${report.periodDays}-day deep dive</i>\n\n` +
            `${netDir} Net flow: <b>${netSign}${formatUsd(report.netFlowUsd)}</b>\n\n` +
            `<pre>${escapeHtml(summaryTable)}</pre>\n\n` +
            `<b>Top Wallets</b> (🐋 whale  💰 profitable)\n` +
            walletsSection +
            `\n\n<i>Based on tracked SOL-paired swaps only. Not financial advice.</i>`;

        await this.sendWithNav(chatId, text, [
            [
                { text: '🧬 Smart Money', callback_data: 'menu_smartmoney' },
                { text: '🔬 Alpha', callback_data: 'menu_alpha' },
            ],
        ]);
        }); // end withLoadingMessage
    }

    // ─── Whale Moves ────────────────────────────────────────────────

    private async sendWhaleMoves(chatId: number, hours: number): Promise<void> {
        await this.withLoadingMessage(
            chatId,
            `⏳ <b>Scanning whale moves (${hours}h)...</b>`,
            () => this.buildWhaleMoves.execute({ hours, limit: 15, maxTransactions: 5000 }),
            async (report, editMsg) => {

        if (report.moves.length === 0) {
            await editMsg(
                `🐋 No whale moves detected in the last ${hours} hour(s).\n` +
                `<i>Try widening the window: /moves 12 or /moves 24</i>`,
            );
            return;
        }

        const netDir = report.netFlowUsd >= 0 ? '🟢' : '🔴';
        const netSign = report.netFlowUsd >= 0 ? '+' : '';

        const moveLines = report.moves.map((m) => {
            const emoji = m.type === 'BUY' ? '🟢' : m.type === 'SELL' ? '🔴' : '🔄';
            const token = m.tokenSymbol ? escapeHtml(m.tokenSymbol) : (m.tokenMint ? truncateAddress(m.tokenMint, 4) : '?');
            const wallet = truncateAddress(m.walletAddress, 4);
            const ago = timeAgo(m.timestamp);
            return (
                `${emoji} <b>${m.type}</b>  ${formatUsd(m.amountUsd)} (${formatSol(m.amountSol)})  ${token}\n` +
                `   👛 <code>${escapeHtml(wallet)}</code>  ·  ${ago}  ·  <a href="${getSolscanTxUrl(m.signature)}">tx</a>`
            );
        });

        const text =
            `🐋 <b>Whale Moves (${report.periodHours}h)</b>\n` +
            `<i>Real-time large wallet activity.</i>\n\n` +
            `Whales active: <b>${report.uniqueWhales}</b>  ·  ` +
            `Total moves: <b>${report.totalMoves}</b>\n` +
            `${netDir} Net flow: <b>${netSign}${formatUsd(report.netFlowUsd)}</b>\n\n` +
            moveLines.join('\n\n') +
            (report.totalMoves > report.moves.length
                ? `\n\n<i>Showing ${report.moves.length} of ${report.totalMoves} moves.</i>`
                : '');

        await this.sendWithNav(chatId, text, [
            [
                { text: '🐋 Whales', callback_data: 'menu_whales' },
                { text: '💸 Profits', callback_data: 'menu_profits' },
                { text: '🧠 Insights', callback_data: 'menu_insights' },
            ],
        ]);
        }); // end withLoadingMessage
    }

    // ─── Dump Warnings ──────────────────────────────────────────────

    private async sendDumpWarnings(chatId: number, hours: number): Promise<void> {
        await this.withLoadingMessage(
            chatId,
            `⏳ <b>Scanning for active whale distribution and dumps (${hours}h)...</b>`,
            () => this.buildDumpWarnings.execute({ hours, topN: 5 }),
            async (report, editMsg) => {

            if (report.dumpingTokens.length === 0) {
                await editMsg(
                    `✅ <b>Market Clear</b>\n` +
                    `No severe whale distribution detected in the last ${hours} hour(s).\n` +
                    `<i>Requires concentrated real-whale selling with net negative flow.</i>`,
                );
                return;
            }

            const tokenLines = report.dumpingTokens.map((t, i) => {
                const symbol = t.symbol ? escapeHtml(t.symbol) : truncateAddress(t.mint, 4);
                return (
                    `${i + 1}. <b>${symbol}</b> 🔴\n` +
                    `   <code>${t.mint}</code>\n` +
                    `   Whale Sellers: <b>${t.whaleSellersCount}</b>\n` +
                    `   Sell Vol: ${formatUsd(t.sellVolumeUsd)}  ·  Buy Vol: ${formatUsd(t.buyVolumeUsd)}\n` +
                    `   Net Flow: <b>${formatUsd(t.netFlowUsd)}</b>`
                );
            });

            const text =
                `⚠️ <b>WHALE DUMP WARNING (${report.periodHours}h)</b> ⚠️\n` +
                `<i>Tokens experiencing heavy distribution by profitable whales.</i>\n\n` +
                `Tokens Scanned: <b>${report.tokensScanned}</b>\n\n` +
                tokenLines.join('\n\n') +
                `\n\n<i>Risk Management: Watch these tokens for liquidity drops or strong selling pressure.</i>`;

            await this.sendWithNav(chatId, text, [
                [
                    { text: '🧠 Insights', callback_data: 'menu_insights' },
                    { text: '🔬 Alpha', callback_data: 'menu_alpha' },
                    { text: '🐋 Whales', callback_data: 'menu_whales' },
                ],
            ]);
        }); // end withLoadingMessage
    }

    // ─── Alpha Scanner ──────────────────────────────────────────────

    private async sendAlphaTokens(chatId: number, days: number): Promise<void> {
        await this.withLoadingMessage(
            chatId,
            `⏳ <b>Scanning for alpha tokens (${days}d)...</b>`,
            () => this.buildAlphaTokens.execute({ days, topN: 8, maxTransactions: 7000 }),
            async (report, editMsg) => {

        if (report.alphaTokens.length === 0) {
            await editMsg(
                `🔬 No alpha signals detected in the last ${days} day(s).\n` +
                `<i>Need smart money accumulating tokens with low wallet counts.</i>`,
            );
            return;
        }

        const tokenLines = report.alphaTokens.map((t, i) => {
            const symbol = t.symbol ? escapeHtml(t.symbol) : truncateAddress(t.mint, 4);
            const concentration = (t.walletConcentration * 100).toFixed(0);
            const momentum = t.recentBuyMomentum >= 1.5 ? '🔥' : t.recentBuyMomentum >= 1.0 ? '📈' : '➡️';

            let scoreEmoji = '⬜';
            if (t.alphaScore >= 70) {
                scoreEmoji = '🟢';
            } else if (t.alphaScore >= 50) {
                scoreEmoji = '🟡';
            } else if (t.alphaScore >= 30) {
                scoreEmoji = '🟠';
            }

            return (
                `${i + 1}. ${scoreEmoji} <b>${symbol}</b>  Alpha: <b>${t.alphaScore}/100</b>\n` +
                `   Smart wallets: <b>${t.smartMoneyWallets}</b>/${t.totalWallets} total (${concentration}% concentration)\n` +
                `   Smart $ in: <b>${formatUsd(t.smartMoneyBuyVolume)}</b>  ·  Avg entry: ${formatUsd(t.avgEntryUsd)}\n` +
                `   ${momentum} Momentum: <b>${t.recentBuyMomentum.toFixed(1)}x</b>  ·  First seen: ${timeAgo(t.firstSeenAt)}`
            );
        });

        const text =
            `🔬 <b>Alpha Scanner (${report.periodDays}d)</b>\n` +
            `<i>Tokens with early smart money positioning.</i>\n\n` +
            `Tokens scanned: <b>${report.tokensScanned}</b>\n` +
            `Alpha signals: <b>${report.alphaTokens.length}</b>\n\n` +
            tokenLines.join('\n\n') +
            `\n\n<b>Legend</b>\n` +
            `🟢 High alpha (70+)  🟡 Medium (50+)  🟠 Low (30+)\n` +
            `🔥 Accelerating buys  📈 Steady  ➡️ Flat\n` +
            `<i>Alpha = smart money concentration + buy momentum + exclusivity. Not financial advice.</i>`;

        await this.sendWithNav(chatId, text, [
            [
                { text: '🧬 Smart Money', callback_data: 'menu_smartmoney' },
                { text: '🧠 Insights', callback_data: 'menu_insights' },
            ],
        ]);
        }); // end withLoadingMessage
    }

    private getDataSpanHours(report: WalletInsightsReport): number {
        if (!report.oldestTransactionAt || !report.newestTransactionAt) {
            return 0;
        }

        const spanMs = report.newestTransactionAt.getTime() - report.oldestTransactionAt.getTime();
        if (spanMs <= 0) {
            return 0;
        }

        return spanMs / (1000 * 60 * 60);
    }

    private calculateInsightsQuality(
        report: WalletInsightsReport,
        botSharePct: number
    ): { score: number; label: 'LOW' | 'MEDIUM' | 'HIGH' } {
        let sampleDepthScore = 8;
        if (report.scannedTransactions >= 4000) {
            sampleDepthScore = 35;
        } else if (report.scannedTransactions >= 2000) {
            sampleDepthScore = 28;
        } else if (report.scannedTransactions >= 800) {
            sampleDepthScore = 20;
        } else if (report.scannedTransactions >= 300) {
            sampleDepthScore = 12;
        }

        let walletBreadthScore = 4;
        if (report.scannedWallets >= 300) {
            walletBreadthScore = 20;
        } else if (report.scannedWallets >= 150) {
            walletBreadthScore = 14;
        } else if (report.scannedWallets >= 60) {
            walletBreadthScore = 10;
        } else if (report.scannedWallets >= 20) {
            walletBreadthScore = 6;
        }

        const signalDepthScore = Math.min(
            30,
            (Math.min(report.realWhaleCount, 10) * 1.8)
            + (Math.min(report.highProfitWalletCount, 10) * 1.4)
            + (Math.min(report.profitableTokenCount, 12) * 0.9)
        );

        const dataSpanHours = this.getDataSpanHours(report);
        const expectedHours = Math.max(12, report.periodDays * 24 * 0.5);
        const dataSpanScore = Math.min(10, (dataSpanHours / expectedHours) * 10);

        const botPenalty = botSharePct >= 70
            ? 22
            : botSharePct >= 55
                ? 16
                : botSharePct >= 40
                    ? 10
                    : botSharePct >= 25
                        ? 4
                        : 0;

        const capPenalty = report.sampledAtLimit ? 6 : 0;

        const score = this.clampNumber(
            Math.round(sampleDepthScore + walletBreadthScore + signalDepthScore + dataSpanScore - botPenalty - capPenalty),
            0,
            100
        );

        if (score >= 75) {
            return { score, label: 'HIGH' };
        }
        if (score >= 50) {
            return { score, label: 'MEDIUM' };
        }
        return { score, label: 'LOW' };
    }

    private classifyMarketRegime(report: WalletInsightsReport): string {
        const totalDirectionalFlow = report.buyFlowUsd + report.sellFlowUsd;
        if (totalDirectionalFlow <= 0) {
            return 'Insufficient directional flow';
        }

        const imbalance = report.netFlowUsd / totalDirectionalFlow;
        if (imbalance >= 0.2) {
            return 'Strong accumulation';
        }
        if (imbalance >= 0.05) {
            return 'Mild accumulation';
        }
        if (imbalance <= -0.2) {
            return 'Strong distribution';
        }
        if (imbalance <= -0.05) {
            return 'Mild distribution';
        }
        return 'Balanced flow';
    }

    private buildInsightsReadout(
        report: WalletInsightsReport,
        botSharePct: number,
        qualityScore: number,
        qualityLabel: 'LOW' | 'MEDIUM' | 'HIGH',
        marketRegime: string
    ): string[] {
        const notes: string[] = [];

        if (qualityLabel === 'HIGH') {
            notes.push(`• Confidence is high (${qualityScore}/100): rankings are statistically stronger this cycle.`);
        } else if (qualityLabel === 'MEDIUM') {
            notes.push(`• Confidence is medium (${qualityScore}/100): use this readout with one more confirmation window.`);
        } else {
            notes.push(`• Confidence is low (${qualityScore}/100): widen horizon with /insights 14 or /insights 30 before biasing.`);
        }

        notes.push(
            report.netFlowUsd >= 0
                ? '• Net flow favors accumulation; prioritize wallets showing both size and repeat activity.'
                : '• Net flow favors distribution; prioritize risk control and watch for continued exit flow.'
        );

        if (report.realWhaleCount > 0 && report.highProfitWalletCount > 0) {
            notes.push('• Signal confluence: both real whales and high-profit wallets are present in the same window.');
        } else if (report.realWhaleCount === 0) {
            notes.push('• No wallets met strict real-whale criteria yet; treat momentum signals as less mature.');
        } else if (report.highProfitWalletCount === 0) {
            notes.push('• Whale activity exists but realized-profit confirmation is weak in this period.');
        }

        if (botSharePct >= 40) {
            notes.push(`• Automation is elevated (${botSharePct.toFixed(0)}% bots); ignore isolated spikes and wait for repeat behavior.`);
        }

        if (report.topProfitTokens.length > 0) {
            const topToken = report.topProfitTokens[0];
            notes.push(
                `• Token focus: ${escapeHtml(topToken.symbol || truncateAddress(topToken.mint, 4))} leads realized alpha this window.`
            );
        }

        if (report.sampledAtLimit) {
            notes.push('• Activity hit the scan cap, so this report is a high-activity snapshot rather than full coverage.');
        }

        notes.push(`• Current regime: <b>${marketRegime}</b>.`);

        return notes;
    }

    private clampNumber(value: number, min: number, max: number): number {
        return Math.min(max, Math.max(min, value));
    }

    private buildFlowVisualization(report: WalletInsightsReport): string {
        const totalFlow = report.buyFlowUsd + report.sellFlowUsd;
        if (totalFlow <= 0) {
            return 'Flow chart unavailable (insufficient trade legs).';
        }

        const width = 18;
        const buyRatio = report.buyFlowUsd / totalFlow;
        const sellRatio = report.sellFlowUsd / totalFlow;

        const buyBars = Math.round(width * buyRatio);
        const sellBars = Math.round(width * sellRatio);

        const buyBarText = (buyBars > 0 ? '█'.repeat(buyBars) : '·').padEnd(width, '·');
        const sellBarText = (sellBars > 0 ? '█'.repeat(sellBars) : '·').padEnd(width, '·');

        return [
            `Buy  ${buyBarText} ${(buyRatio * 100).toFixed(0)}%`,
            `Sell ${sellBarText} ${(sellRatio * 100).toFixed(0)}%`,
        ].join('\n');
    }

    private formatInsightsTable(headers: string[], rows: string[][]): string {
        const columnWidths = headers.map((header, index) => {
            let maxLength = header.length;
            for (const row of rows) {
                const cell = row[index] || '';
                if (cell.length > maxLength) {
                    maxLength = cell.length;
                }
            }
            return maxLength;
        });

        const formatCell = (value: string, width: number): string => {
            if (value.length >= width) {
                return value;
            }
            return value.padEnd(width, ' ');
        };

        const formatRow = (values: string[]): string => values
            .map((value, index) => formatCell(value || '', columnWidths[index]))
            .join('  ');

        const headerRow = formatRow(headers);
        const divider = columnWidths.map(width => '-'.repeat(width)).join('  ');
        const bodyRows = rows.map((row) => formatRow(row));

        return [headerRow, divider, ...bodyRows].join('\n');
    }

    private async sendWalletInfo(chatId: number, address: string): Promise<void> {
        const txs = await this.transactionRepository.getByWallet(address, 10);

        if (txs.length === 0) {
            await this.sendWithNav(
                chatId,
                `👛 No recorded transactions for <code>${escapeHtml(truncateAddress(address, 6))}</code>\n\n` +
                `<a href="${getSolscanWalletUrl(address)}">View on Solscan</a>`,
            );
            return;
        }

        const totalVolume = txs.reduce((sum, t) => sum + t.amountUsd, 0);
        const buys = txs.filter(t => t.type === 'BUY').length;
        const sells = txs.filter(t => t.type === 'SELL').length;
        const swaps = txs.filter(t => t.type === 'SWAP').length;

        // Look up whale intelligence from the whale repository
        let whaleSection = '';
        if (this.whaleRepository) {
            const whaleMap = await this.whaleRepository.findByAddresses([address]);
            const whale = whaleMap.get(address);
            if (whale) {
                const behaviorEmoji: Record<string, string> = {
                    accumulator: '📥 Accumulator',
                    distributor: '📤 Distributor',
                    flipper: '⚡ Flipper',
                    'diamond-hands': '💎 Diamond Hands',
                    mixed: '🔀 Mixed',
                };
                const verified = whale.isVerifiedWhale ? '✅ Verified Whale' : '❓ Unverified';
                const botLabel = whale.botScore != null
                    ? (whale.botScore >= 60 ? `🤖 Likely Bot (${whale.botScore})` : `👤 Human-likely (${whale.botScore})`)
                    : '';
                const behavior = whale.behaviorTag ? (behaviorEmoji[whale.behaviorTag] ?? whale.behaviorTag) : '';
                const pnl = whale.realizedPnlUsd != null
                    ? `${whale.realizedPnlUsd >= 0 ? '📈' : '📉'} PnL: <b>${whale.realizedPnlUsd >= 0 ? '+' : ''}${formatUsd(whale.realizedPnlUsd)}</b>`
                    : '';
                const winRate = whale.winRate != null ? `Win rate: <b>${(whale.winRate * 100).toFixed(0)}%</b>` : '';
                const appearances = whale.verifiedAppearances
                    ? `Appearances: <b>${whale.verifiedAppearances}</b>`
                    : '';

                whaleSection =
                    `\n🐋 <b>Whale Intelligence</b>\n` +
                    `${verified}  ${botLabel}\n` +
                    (behavior ? `Strategy: ${behavior}\n` : '') +
                    (pnl || winRate ? `${[pnl, winRate].filter(Boolean).join('  |  ')}\n` : '') +
                    (appearances ? `${appearances}\n` : '') +
                    (whale.tags && whale.tags.length > 0 ? `Tags: ${whale.tags.map(t => `<code>${escapeHtml(t)}</code>`).join(' ')}\n` : '');
            }
        }

        const header =
            `👛 <b>Wallet: </b><code>${escapeHtml(truncateAddress(address, 6))}</code>\n\n` +
            `💰  Volume tracked: <b>${formatUsd(totalVolume)}</b>\n` +
            `📊  Transactions: <b>${txs.length}</b> (🟢${buys} 🔴${sells} 🔄${swaps})\n` +
            `⏱  Last active: <b>${timeAgo(txs[0].timestamp)}</b>\n` +
            whaleSection +
            `\n<b>Recent activity:</b>\n`;

        const lines = txs.slice(0, 5).map((t) => this.formatTransactionLine(t));

        await this.sendWithNav(chatId, header + '\n' + lines.join('\n\n'), [
            [{ text: '🔗 View on Solscan', url: getSolscanWalletUrl(address) }],
            [
                { text: '🐋 Whales', callback_data: 'menu_whales' },
                { text: '📋 Recent', callback_data: 'menu_recent' },
            ],
        ]);
    }

    // ─── Formatting Helpers ──────────────────────────────────────────

    /**
     * Format a single transaction as a compact multi-line block for lists.
     */
    private formatTransactionLine(t: TransactionEntity): string {
        const emoji = getTransactionEmoji(t.type);
        const sol = formatSol(t.amountSol);
        const usd = formatUsd(t.amountUsd);
        const wallet = truncateAddress(t.walletAddress);
        const ago = timeAgo(t.timestamp);

        let tokenPair = '';
        if (t.fromToken && t.toToken) {
            const from = escapeHtml(t.fromToken.symbol || truncateAddress(t.fromToken.mint));
            const to = escapeHtml(t.toToken.symbol || truncateAddress(t.toToken.mint));
            tokenPair = `  ${from} ➜ ${to}`;
        } else if (t.tokenSymbol) {
            tokenPair = `  ${escapeHtml(t.tokenSymbol)}`;
        }

        return (
            `${emoji} <b>${t.type}</b>  ${sol} (${usd})${tokenPair}\n` +
            `   👛 <code>${escapeHtml(wallet)}</code>  ·  ${ago}  ·  <a href="${getSolscanTxUrl(t.signature)}">tx</a>`
        );
    }

    // ─── Inline Callback Actions ─────────────────────────────────────

    private async handleSubscribeCallback(chatId: number): Promise<void> {
        const chatIdStr = String(chatId);
        const subscription = await this.subscriptionRepository.subscribe(chatIdStr, {
            trialDays: this.premiumConfig.trialDays,
        });

        this.onSubscriptionChange?.();
        await this.sendWithNav(
            chatId,
            `🔔 Subscription active.\n${this.formatPlanStatusLine(subscription)}`,
            [[{ text: '⚙️ Settings', callback_data: 'nav_settings' }]],
        );
    }

    private async handleUnsubscribeCallback(chatId: number): Promise<void> {
        const chatIdStr = String(chatId);
        const unsubscribed = await this.subscriptionRepository.unsubscribe(chatIdStr);
        this.onSubscriptionChange?.();

        if (unsubscribed) {
            await this.sendWithNav(chatId, '🔕 Unsubscribed. Use /subscribe to re-enable.', [
                [{ text: '🔔 Re-subscribe', callback_data: 'menu_subscribe' }],
            ]);
        } else {
            await this.sendWithNav(chatId, 'You weren\'t subscribed.', [
                [{ text: '🔔 Subscribe', callback_data: 'menu_subscribe' }],
            ]);
        }
    }

    private async handlePostTwitterCallback(
        data: string,
        chatId: number,
    ): Promise<void> {
        const signature = data.replace('post_twitter:', '');
        const tx = await this.transactionRepository.findBySignature(signature);

        if (!tx) {
            await this.bot.sendMessage(chatId, 'Transaction not found.');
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
    }
}
