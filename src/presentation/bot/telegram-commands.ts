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
import { ParsedTransactionDTO, TelegramConfig, TransactionEntity } from '../../shared/types';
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
    WalletInsightsService,
} from '../../application/services/wallet-insights.service';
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
    private walletInsightsService: WalletInsightsService;

    constructor(
        private readonly bot: TelegramBot,
        private readonly transactionRepository: ITransactionRepository,
        private readonly subscriptionRepository: ISubscriptionRepository,
        private readonly tweetGenerator: ITweetGenerator,
        private readonly twitterService: ITwitterService,
        telegramConfig?: Pick<TelegramConfig, 'adminChatIds'>,
    ) {
        this.adminChatIds = new Set(telegramConfig?.adminChatIds ?? []);
        this.walletInsightsService = new WalletInsightsService(this.transactionRepository);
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
            const isSubscribed = await this.subscriptionRepository.isSubscribed(chatId);

            const isPrivate = msg.chat.type === 'private';
            const name = isPrivate
                ? msg.from?.first_name || 'there'
                : msg.chat.title || 'everyone';

            if (!isSubscribed) {
                await this.subscriptionRepository.subscribe(chatId);
                this.onSubscriptionChange?.();
            }

            const welcome =
                `🐋 <b>What Whales Do</b>\n\n` +
                `Hey ${escapeHtml(name)}! You're now subscribed to real-time whale alerts on Solana.\n\n` +
                `You'll get notified when large swaps happen — buys, sells, and token swaps worth thousands of dollars.\n\n` +
                `Use the menu below to explore. 👇`;

            await this.sendMainMenu(msg.chat.id, welcome);
        });

        // /help — command overview
        this.bot.onText(/^\/help(@\w+)?$/i, (msg) => {
            const helpText =
                `🐋 <b>What Whales Do</b> — Command Reference\n\n` +
                `<b>Alerts</b>\n` +
                `/subscribe — Subscribe to whale alerts\n` +
                `/unsubscribe — Stop receiving alerts\n\n` +
                `<b>Explore</b>\n` +
                `/recent — Last 5 large transactions\n` +
                `/buys — Recent large buys\n` +
                `/sells — Recent large sells\n` +
                `/top — Top 5 biggest transactions (24h)\n` +
                `/insights [days] — Whale + profit dashboard\n` +
                `/whales [days] — Real whale wallets (bot-filtered)\n` +
                `/profits [days] — High-profit wallets\n` +
                `/wallet &lt;address&gt; — Lookup a wallet's history\n\n` +
                `<b>Info</b>\n` +
                `/status — Bot uptime &amp; stats\n` +
                `/menu — Interactive menu\n` +
                `/help — This message`;
            this.bot.sendMessage(msg.chat.id, helpText, { parse_mode: 'HTML' });
        });

        // /status — bot health + subscriber count
        this.bot.onText(/^\/status(@\w+)?$/i, async (msg) => {
            await this.sendStatusMessage(msg.chat.id);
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
            const days = Math.min(30, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 7));
            await this.sendInsights(msg.chat.id, days);
        });

        // /whales [days] — real whale wallets
        this.bot.onText(/^\/whales(?:@\w+)?(?:\s+(\d+))?$/i, async (msg, match) => {
            const days = Math.min(30, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 7));
            await this.sendWhaleWallets(msg.chat.id, days, 7);
        });

        // /profits [days] — high-profit wallets
        this.bot.onText(/^\/profits(?:@\w+)?(?:\s+(\d+))?$/i, async (msg, match) => {
            const days = Math.min(30, Math.max(1, match?.[1] ? parseInt(match[1], 10) : 7));
            await this.sendProfitWallets(msg.chat.id, days, 7);
        });

        // /wallet <address> — lookup a wallet's recent transactions
        this.bot.onText(/^\/wallet(?:@\w+)?\s+([A-Za-z0-9]{32,44})$/i, async (msg, match) => {
            const address = match?.[1];
            if (!address) {
                this.bot.sendMessage(msg.chat.id, '⚠️ Usage: /wallet <solana_address>');
                return;
            }
            await this.sendWalletInfo(msg.chat.id, address);
        });

        // /wallet without address — show usage
        this.bot.onText(/^\/wallet(@\w+)?$/i, (msg) => {
            this.bot.sendMessage(
                msg.chat.id,
                '⚠️ Please provide a wallet address.\n\nUsage: <code>/wallet &lt;address&gt;</code>',
                { parse_mode: 'HTML' },
            );
        });

        // /subscribe
        this.bot.onText(/^\/subscribe(@\w+)?$/i, async (msg) => {
            const chatId = String(msg.chat.id);
            const isSubscribed = await this.subscriptionRepository.isSubscribed(chatId);

            if (isSubscribed) {
                this.bot.sendMessage(msg.chat.id, '🔔 You\'re already subscribed to whale alerts.');
                return;
            }

            await this.subscriptionRepository.subscribe(chatId);
            this.onSubscriptionChange?.();
            this.bot.sendMessage(
                msg.chat.id,
                '🔔 Subscribed! You\'ll now receive whale alerts in real-time.\nUse /unsubscribe to stop.',
            );
        });

        // /unsubscribe
        this.bot.onText(/^\/unsubscribe(@\w+)?$/i, async (msg) => {
            const chatId = String(msg.chat.id);
            const unsubscribed = await this.subscriptionRepository.unsubscribe(chatId);
            this.onSubscriptionChange?.();

            if (unsubscribed) {
                this.bot.sendMessage(
                    msg.chat.id,
                    '🔕 Unsubscribed. You won\'t receive alerts anymore.\nUse /subscribe to re-enable.',
                );
            } else {
                this.bot.sendMessage(msg.chat.id, 'You weren\'t subscribed.');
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

                switch (true) {
                    case data === 'menu_status':
                        await this.sendStatusMessage(chatId);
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
                        await this.sendInsights(chatId, 7);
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

    // ─── Interactive Menu ────────────────────────────────────────────

    private async sendMainMenu(chatId: number, title?: string): Promise<void> {
        const isSubscribed = await this.subscriptionRepository.isSubscribed(String(chatId));

        const text = title || '🐋 <b>What Whales Do</b>\n\nWhat would you like to see?';
        const keyboard = {
            inline_keyboard: [
                [
                    { text: '🟢 Recent Buys', callback_data: 'menu_buys' },
                    { text: '🔴 Recent Sells', callback_data: 'menu_sells' },
                ],
                [
                    { text: '🏆 Top Transactions', callback_data: 'menu_top' },
                    { text: '📋 All Recent', callback_data: 'menu_recent' },
                ],
                [
                    { text: '🧠 Insights', callback_data: 'menu_insights' },
                ],
                [
                    { text: '📊 Status', callback_data: 'menu_status' },
                    isSubscribed
                        ? { text: '🔕 Unsubscribe', callback_data: 'menu_unsubscribe' }
                        : { text: '🔔 Subscribe', callback_data: 'menu_subscribe' },
                ],
            ],
        };

        await this.bot.sendMessage(chatId, text, {
            parse_mode: 'HTML',
            reply_markup: keyboard as any,
        });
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
        const isSubscribed = await this.subscriptionRepository.isSubscribed(String(chatId));

        const text =
            `📊 <b>Bot Status</b>\n\n` +
            `⏱  Uptime: <b>${uptimeStr}</b>\n` +
            `📦  Transactions tracked: <b>${stats.total}</b>\n` +
            `🐋  Whale transactions: <b>${stats.whaleTransactions}</b>\n` +
            `📰  Tweets posted: <b>${stats.tweeted}</b>\n` +
            `👥  Active subscribers: <b>${subs.length}</b>\n\n` +
            `🔔  Your status: ${isSubscribed ? '<b>Subscribed ✅</b>' : '<b>Not subscribed ❌</b>'}`;

        await this.bot.sendMessage(chatId, text, { parse_mode: 'HTML' });
    }

    private async sendRecentTransactions(chatId: number, count: number): Promise<void> {
        const txs = await this.transactionRepository.getRecent(count);

        if (txs.length === 0) {
            await this.bot.sendMessage(chatId, 'No transactions recorded yet.');
            return;
        }

        const header = `📋 <b>Last ${txs.length} Transaction${txs.length > 1 ? 's' : ''}</b>\n`;
        const lines = txs.map((t) => this.formatTransactionLine(t));
        await this.bot.sendMessage(chatId, header + '\n' + lines.join('\n\n'), { parse_mode: 'HTML', disable_web_page_preview: true });
    }

    private async sendFilteredTransactions(chatId: number, type: 'BUY' | 'SELL', count: number): Promise<void> {
        const all = await this.transactionRepository.getRecent(50);
        const filtered = all.filter(t => t.type === type).slice(0, count);

        if (filtered.length === 0) {
            const emoji = type === 'BUY' ? '🟢' : '🔴';
            await this.bot.sendMessage(chatId, `${emoji} No recent ${type.toLowerCase()}s found.`);
            return;
        }

        const emoji = type === 'BUY' ? '🟢' : '🔴';
        const header = `${emoji} <b>Recent Large ${type === 'BUY' ? 'Buys' : 'Sells'}</b>\n`;
        const lines = filtered.map((t) => this.formatTransactionLine(t));
        await this.bot.sendMessage(chatId, header + '\n' + lines.join('\n\n'), { parse_mode: 'HTML', disable_web_page_preview: true });
    }

    private async sendTopTransactions(chatId: number, count: number): Promise<void> {
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const txs = await this.transactionRepository.getWhaleTransactions(since);
        const sorted = txs.sort((a, b) => b.amountUsd - a.amountUsd).slice(0, count);

        if (sorted.length === 0) {
            await this.bot.sendMessage(chatId, '🏆 No large transactions in the last 24 hours.');
            return;
        }

        const header = `🏆 <b>Top ${sorted.length} Transactions (24h)</b>\n`;
        const lines = sorted.map((t, i) => {
            const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `#${i + 1}`;
            return `${medal} ${this.formatTransactionLine(t)}`;
        });
        await this.bot.sendMessage(chatId, header + '\n' + lines.join('\n\n'), { parse_mode: 'HTML', disable_web_page_preview: true });
    }

    private async sendInsights(chatId: number, days: number): Promise<void> {
        const report = await this.walletInsightsService.buildReport({
            days,
            topN: 5,
            maxTransactions: 7000,
        });

        if (report.scannedTransactions === 0) {
            await this.bot.sendMessage(
                chatId,
                `🧠 No data in the last ${days} day(s). Try again later after more transactions are collected.`
            );
            return;
        }

        const botSharePct = report.scannedWallets > 0
            ? (report.likelyBots / report.scannedWallets) * 100
            : 0;

        const summaryTable = this.formatInsightsTable(
            ['Metric', 'Value'],
            [
                ['Tx scanned', report.scannedTransactions.toString()],
                ['Wallets analyzed', report.scannedWallets.toString()],
                ['Likely bots', `${report.likelyBots} (${botSharePct.toFixed(0)}%)`],
                ['Net flow', formatUsd(report.netFlowUsd)],
                ['Buy flow', formatUsd(report.buyFlowUsd)],
                ['Sell flow', formatUsd(report.sellFlowUsd)],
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

        const notes: string[] = [];
        notes.push(
            report.netFlowUsd >= 0
                ? '• Market flow shows net accumulation (buy pressure > sell pressure).'
                : '• Market flow shows net distribution (sell pressure > buy pressure).'
        );
        notes.push(
            botSharePct >= 40
                ? `• Bot activity is high (${botSharePct.toFixed(0)}%), so focus on filtered rankings.`
                : `• Bot activity is moderate (${botSharePct.toFixed(0)}%), rankings are relatively cleaner.`
        );
        if (report.topProfitTokens.length > 0) {
            const topToken = report.topProfitTokens[0];
            notes.push(
                `• Strongest realized alpha token: ${escapeHtml(topToken.symbol || truncateAddress(topToken.mint, 4))}.`
            );
        }

        const text =
            `🧠 <b>Smart Wallet Insights (${report.periodDays}d)</b>\n\n` +
            `<pre>${escapeHtml(summaryTable)}</pre>\n` +
            `<pre>${escapeHtml(this.buildFlowVisualization(report))}</pre>\n\n` +
            `<b>Top Real Whales</b>\n<pre>${escapeHtml(whalesTable)}</pre>\n\n` +
            `<b>Top Profit Wallets</b>\n<pre>${escapeHtml(profitsTable)}</pre>\n\n` +
            `<b>Top Profit Tokens</b>\n<pre>${escapeHtml(tokensTable)}</pre>\n\n` +
            `<b>Readout</b>\n${notes.join('\n')}\n• Educational only, not financial advice.`;

        await this.bot.sendMessage(chatId, text, {
            parse_mode: 'HTML',
            disable_web_page_preview: true,
        });
    }

    private async sendWhaleWallets(chatId: number, days: number, count: number): Promise<void> {
        const report = await this.walletInsightsService.buildReport({
            days,
            topN: count,
            maxTransactions: 7000,
        });

        if (report.topWhales.length === 0) {
            await this.bot.sendMessage(
                chatId,
                `🐋 No qualifying real whale wallets found in the last ${days} day(s).`
            );
            return;
        }

        const table = this.formatInsightsTable(
            ['#', 'Wallet', 'Volume', 'AvgTx', 'Score', 'Bot'],
            report.topWhales.map((row, index) => [
                `${index + 1}`,
                truncateAddress(row.walletAddress, 4),
                formatUsd(row.totalVolumeUsd),
                formatUsd(row.avgTxUsd),
                `${row.whaleScore}`,
                `${row.botScore}`,
            ])
        );

        const text =
            `🐋 <b>Real Whale Wallets (${report.periodDays}d)</b>\n` +
            `<i>Bot-filtered wallets ranked by whale quality score.</i>\n\n` +
            `<pre>${escapeHtml(table)}</pre>`;

        await this.bot.sendMessage(chatId, text, { parse_mode: 'HTML' });
    }

    private async sendProfitWallets(chatId: number, days: number, count: number): Promise<void> {
        const report = await this.walletInsightsService.buildReport({
            days,
            topN: count,
            maxTransactions: 7000,
        });

        if (report.topProfitWallets.length === 0) {
            await this.bot.sendMessage(
                chatId,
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

        await this.bot.sendMessage(chatId, text, { parse_mode: 'HTML' });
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
            await this.bot.sendMessage(
                chatId,
                `👛 No recorded transactions for <code>${escapeHtml(truncateAddress(address, 6))}</code>\n\n` +
                `<a href="${getSolscanWalletUrl(address)}">View on Solscan</a>`,
                { parse_mode: 'HTML', disable_web_page_preview: true },
            );
            return;
        }

        const totalVolume = txs.reduce((sum, t) => sum + t.amountUsd, 0);
        const buys = txs.filter(t => t.type === 'BUY').length;
        const sells = txs.filter(t => t.type === 'SELL').length;
        const swaps = txs.filter(t => t.type === 'SWAP').length;

        const header =
            `👛 <b>Wallet: </b><code>${escapeHtml(truncateAddress(address, 6))}</code>\n\n` +
            `💰  Volume tracked: <b>${formatUsd(totalVolume)}</b>\n` +
            `📊  Transactions: <b>${txs.length}</b> (🟢${buys} 🔴${sells} 🔄${swaps})\n` +
            `⏱  Last active: <b>${timeAgo(txs[0].timestamp)}</b>\n\n` +
            `<b>Recent activity:</b>\n`;

        const lines = txs.slice(0, 5).map((t) => this.formatTransactionLine(t));

        const keyboard = {
            inline_keyboard: [[
                { text: '🔗 View on Solscan', url: getSolscanWalletUrl(address) },
            ]],
        };

        await this.bot.sendMessage(chatId, header + '\n' + lines.join('\n\n'), {
            parse_mode: 'HTML',
            disable_web_page_preview: true,
            reply_markup: keyboard as any,
        });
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
        const isSubscribed = await this.subscriptionRepository.isSubscribed(chatIdStr);

        if (isSubscribed) {
            await this.bot.sendMessage(chatId, '🔔 You\'re already subscribed.');
        } else {
            await this.subscriptionRepository.subscribe(chatIdStr);
            this.onSubscriptionChange?.();
            await this.bot.sendMessage(chatId, '🔔 Subscribed! You\'ll now receive whale alerts in real-time.');
        }
    }

    private async handleUnsubscribeCallback(chatId: number): Promise<void> {
        const chatIdStr = String(chatId);
        const unsubscribed = await this.subscriptionRepository.unsubscribe(chatIdStr);
        this.onSubscriptionChange?.();

        if (unsubscribed) {
            await this.bot.sendMessage(chatId, '🔕 Unsubscribed. Use /subscribe to re-enable.');
        } else {
            await this.bot.sendMessage(chatId, 'You weren\'t subscribed.');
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
