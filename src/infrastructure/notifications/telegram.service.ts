/**
 * Telegram Service Implementation
 * Implements ITelegramService interface
 */

import Bottleneck from 'bottleneck';
import TelegramBot from 'node-telegram-bot-api';
import { ITelegramService, ISubscriptionRepository, TelegramMessageOptions } from '../../core/interfaces';
import {
    AlertPreferences,
    ParsedTransactionDTO,
    Result,
    SubscriptionEntity,
    TradingSignalDTO,
    ok,
    err,
    TelegramConfig,
} from '../../shared/types';
import { TelegramApiError } from '../../shared/errors';
import logger from '../../shared/utils/logger';
import {
    getSolscanTxUrl,
    formatUsd,
    formatSol,
    truncateAddress,
} from '../../shared/utils';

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
 * Format a Telegram alert message using HTML.
 * Visual style varies by alert tier (WHALE / HIGH_VALUE) and tx type (BUY / SELL / SWAP).
 */
function formatTelegramAlert(tx: ParsedTransactionDTO): string {
    const sol = formatSol(tx.amountSol);
    const usd = formatUsd(tx.amountUsd);
    const wallet = truncateAddress(tx.walletAddress);
    const isWhale = tx.alertType === 'WHALE';

    // ── Header — distinct per tier ───────────────────────────
    const header = isWhale
        ? '🐋🐋🐋  <b>W H A L E   A L E R T</b>  🐋🐋🐋'
        : '⚡  <b>Large Transaction Detected</b>';

    // ── Action line — distinct per tx type ───────────────────
    let actionLine: string;
    switch (tx.type) {
        case 'BUY':
            actionLine = `🟢 <b>BUY</b>   ${sol}  →  ${usd}`;
            break;
        case 'SELL':
            actionLine = `🔴 <b>SELL</b>   ${sol}  →  ${usd}`;
            break;
        case 'SWAP':
        default:
            actionLine = `🔄 <b>SWAP</b>   ${sol}  →  ${usd}`;
            break;
    }

    // ── Token pair ───────────────────────────────────────────
    let tokenLine = '';
    if (tx.fromToken && tx.toToken) {
        const from = escapeHtml(tx.fromToken.symbol || truncateAddress(tx.fromToken.mint));
        const to = escapeHtml(tx.toToken.symbol || truncateAddress(tx.toToken.mint));
        tokenLine = `🔀  ${from}  ➜  ${to}`;
    } else if (tx.tokenSymbol) {
        tokenLine = `🪙  ${escapeHtml(tx.tokenSymbol)}`;
    }

    const confidenceLine = tx.alertMetadata
        ? `🎯  <b>Confidence:</b> ${tx.alertMetadata.confidenceScore}/100`
        : '';

    const reasons = tx.alertMetadata?.reasons.slice(0, 2).map((reason) => `• ${escapeHtml(reason)}`) ?? [];

    const contextLine = tx.alertMetadata?.wallet24hTxCount && tx.alertMetadata.wallet24hTxCount > 0
        ? `📈  24h wallet activity: <b>${tx.alertMetadata.wallet24hTxCount}</b> large tx`
        : '';

    // ── Assemble ─────────────────────────────────────────────
    const lines: string[] = [
        header,
        '',
        actionLine,
    ];

    if (tokenLine) {
        lines.push(tokenLine);
    }

    if (confidenceLine) {
        lines.push(confidenceLine);
    }

    if (contextLine) {
        lines.push(contextLine);
    }

    if (reasons.length > 0) {
        lines.push('🧠  <b>Why this alert</b>', ...reasons);
    }

    lines.push('', `👛  <code>${escapeHtml(wallet)}</code>`);

    return lines.join('\n');
}

function formatTradingSignal(signal: TradingSignalDTO): string {
    const header = signal.direction === 'BUY'
        ? '📈 <b>BUY SIGNAL</b> '
        : '📉 <b>SELL SIGNAL</b> ';

    const netFlowText = `${signal.netFlowUsd >= 0 ? '+' : '-'}${formatUsd(Math.abs(signal.netFlowUsd))}`;
    const reasons = signal.reasons.slice(0, 4).map((reason) => `• ${escapeHtml(reason)}`);

    const lines = [
        header,
        `🎯 <b>Confidence:</b> ${signal.confidenceScore}/100`,
        `🕒 <b>Window:</b> ${signal.windowMinutes}m  •  <b>Samples:</b> ${signal.sampleSize}`,
        `🟢 <b>Buy Flow:</b> ${formatUsd(signal.buyFlowUsd)}`,
        `🔴 <b>Sell Flow:</b> ${formatUsd(signal.sellFlowUsd)}`,
        `⚖️ <b>Net Flow:</b> ${netFlowText}`,
    ];

    if (reasons.length > 0) {
        lines.push('', '🧠 <b>Signal Readout</b>', ...reasons);
    }

    lines.push('', '⚠️ Educational signal only, not financial advice.');

    return lines.join('\n');
}

const DEFAULT_ALERT_PREFERENCES: AlertPreferences = {
    minAlertUsd: 5000,
    minConfidenceScore: 60,
    allowedAlertTypes: ['WHALE', 'HIGH_VALUE'],
    allowedTransactionTypes: ['BUY', 'SELL', 'SWAP'],
};

const TELEGRAM_WHALE_ALERT_MIN_USD = 1_000_000;

function hasAlertAccess(subscription: SubscriptionEntity, at: Date = new Date()): boolean {
    if (!subscription.isActive) {
        return false;
    }

    if (subscription.isPaid && subscription.paidUntil && subscription.paidUntil > at) {
        return true;
    }

    if (subscription.trialEndsAt && subscription.trialEndsAt > at) {
        return true;
    }

    return false;
}

function getAlertPreferences(subscription: SubscriptionEntity): AlertPreferences {
    return {
        ...DEFAULT_ALERT_PREFERENCES,
        ...subscription.alertPreferences,
    };
}

function shouldSendToSubscriber(subscription: SubscriptionEntity, tx: ParsedTransactionDTO): boolean {
    if (!hasAlertAccess(subscription)) {
        return false;
    }

    const preferences = getAlertPreferences(subscription);

    if (tx.amountUsd < preferences.minAlertUsd) {
        return false;
    }

    if (!preferences.allowedTransactionTypes.includes(tx.type)) {
        return false;
    }

    if (tx.alertType && !preferences.allowedAlertTypes.includes(tx.alertType)) {
        return false;
    }

    const confidence = tx.alertMetadata?.confidenceScore ?? 0;
    if (confidence < preferences.minConfidenceScore) {
        return false;
    }

    return true;
}

function shouldSendSignalToSubscriber(
    subscription: SubscriptionEntity,
    signal: TradingSignalDTO
): boolean {
    if (!hasAlertAccess(subscription)) {
        return false;
    }

    const preferences = getAlertPreferences(subscription);
    const totalDirectionalFlow = signal.buyFlowUsd + signal.sellFlowUsd;

    if (signal.confidenceScore < preferences.minConfidenceScore) {
        return false;
    }

    if (totalDirectionalFlow < preferences.minAlertUsd) {
        return false;
    }

    return true;
}

export interface TelegramServiceConfig extends TelegramConfig {
    dryRun?: boolean;
    rateLimit?: {
        minTime: number;
        maxConcurrent: number;
    };
}

export class TelegramService implements ITelegramService {
    private bot: TelegramBot | null = null;
    private limiter: Bottleneck;
    private enabled: boolean;
    private dryRun: boolean;
    private ready: boolean = false;
    private botToken: string = '';

    constructor(
        config: TelegramServiceConfig,
        private readonly subscriptionRepository: ISubscriptionRepository
    ) {
        this.enabled = config.enabled;
        this.dryRun = config.dryRun ?? false;

        this.limiter = new Bottleneck({
            minTime: config.rateLimit?.minTime ?? 1000,
            maxConcurrent: config.rateLimit?.maxConcurrent ?? 1,
        });

        if (this.enabled && !this.dryRun && config.botToken) {
            this.initializeBot(config.botToken);
        } else {
            logger.info(
                `Telegram service initialized (enabled: ${this.enabled}, dryRun: ${this.dryRun})`
            );
        }
    }

    private initializeBot(token: string): void {
        try {
            // Initialize without polling - polling will be started via start()
            this.bot = new TelegramBot(token);
            this.botToken = token;

            // Handle polling errors gracefully (409 conflicts, network issues)
            this.bot.on('polling_error', (error: Error) => {
                const msg = (error as any)?.message || String(error);
                if (msg.includes('409 Conflict')) {
                    logger.warn('Telegram polling conflict detected — another instance may be running. Retrying...');
                } else {
                    logger.error('Telegram polling error:', msg);
                }
            });

            logger.info('✅ Telegram bot initialized');
        } catch (error) {
            logger.error('Failed to initialize Telegram bot:', error);
            this.enabled = false;
        }
    }

    async start(): Promise<void> {
        if (!this.bot) {
            throw new TelegramApiError('Telegram bot not initialized');
        }

        try {
            // Clear any stale getUpdates session from a previous crash/restart.
            // This prevents the "409 Conflict: terminated by other getUpdates request" error.
            // Step 1: Stop any local polling
            try {
                await this.bot.stopPolling();
            } catch {
                // Ignore — may not have been polling
            }

            // Step 2: Call deleteWebhook with drop_pending_updates to force-reset
            // the bot's session on Telegram's servers
            try {
                const token = this.botToken;
                if (token) {
                    const res = await fetch(
                        `https://api.telegram.org/bot${token}/deleteWebhook?drop_pending_updates=true`
                    );
                    const body = await res.json();
                    logger.debug('Cleared Telegram webhook/pending updates:', body);

                    // Small delay to let Telegram release the polling lock
                    await new Promise(resolve => setTimeout(resolve, 2000));
                }
            } catch (err) {
                logger.debug('Could not clear Telegram session (non-fatal):', err);
            }

            // Step 3: Start polling
            await this.bot.startPolling({ restart: true });
            this.ready = true;
            logger.info('✅ Telegram bot started polling');
        } catch (error) {
            logger.error('Failed to start Telegram polling:', error);
            throw new TelegramApiError(`Failed to start polling: ${error}`);
        }
    }

    async stop(): Promise<void> {
        if (this.bot) {
            await this.bot.stopPolling();
            this.ready = false;
            logger.info('Telegram bot stopped');
        }
    }

    async sendMessage(
        chatId: string,
        text: string,
        options?: TelegramMessageOptions
    ): Promise<Result<string>> {
        return this.limiter.schedule(async () => {
            try {
                if (this.dryRun) {
                    logger.info(`[DRY RUN] Would send to ${chatId}:\n${text}`);
                    return ok('dry-run-message-id');
                }

                if (!this.enabled || !this.bot) {
                    return err(new TelegramApiError('Telegram is disabled or not initialized'));
                }

                const message = await this.bot.sendMessage(chatId, text, {
                    parse_mode: options?.parseMode,
                    reply_markup: options?.replyMarkup as any,
                });

                return ok(String(message.message_id));
            } catch (error) {
                logger.error('Failed to send Telegram message:', error);
                return err(
                    error instanceof Error
                        ? error
                        : new TelegramApiError(String(error))
                );
            }
        });
    }

    async sendWhaleAlert(transaction: ParsedTransactionDTO): Promise<Result<void>> {
        try {
            if (transaction.alertType !== 'WHALE') {
                return ok(undefined);
            }

            if (transaction.amountUsd < TELEGRAM_WHALE_ALERT_MIN_USD) {
                logger.debug(
                    `Skipping Telegram whale alert below $${TELEGRAM_WHALE_ALERT_MIN_USD.toLocaleString('en-US')}: ${transaction.signature}`
                );
                return ok(undefined);
            }

            const text = formatTelegramAlert(transaction);

            // Create inline keyboard with Solscan link
            const keyboard = {
                inline_keyboard: [
                    [
                        { text: '🔗 View on Solscan', url: getSolscanTxUrl(transaction.signature) }
                    ]
                ]
            };

            // Broadcast to all active subscribers
            const subscribers = await this.subscriptionRepository.findAllActive();

            if (subscribers.length === 0) {
                logger.debug('No active subscribers, skipping alert');
                return ok(undefined);
            }

            let sent = 0;
            let skipped = 0;
            for (const sub of subscribers) {
                if (!shouldSendToSubscriber(sub, transaction)) {
                    skipped++;
                    continue;
                }

                const result = await this.sendMessage(sub.chatId, text, {
                    parseMode: 'HTML',
                    replyMarkup: keyboard,
                });
                if (result.success) {
                    sent++;
                }
            }

            logger.info(`📣 Alert sent to ${sent}/${subscribers.length} subscriber(s) (skipped ${skipped} by plan/preferences)`);

            return ok(undefined);
        } catch (error) {
            logger.error('Failed to send alert:', error);
            return err(
                error instanceof Error
                    ? error
                    : new TelegramApiError(String(error))
            );
        }
    }

    async sendTradingSignal(signal: TradingSignalDTO): Promise<Result<void>> {
        try {
            const text = formatTradingSignal(signal);
            const subscribers = await this.subscriptionRepository.findAllActive();

            if (subscribers.length === 0) {
                logger.debug('No active subscribers, skipping trading signal');
                return ok(undefined);
            }

            let sent = 0;
            let skipped = 0;

            for (const sub of subscribers) {
                if (!shouldSendSignalToSubscriber(sub, signal)) {
                    skipped++;
                    continue;
                }

                const result = await this.sendMessage(sub.chatId, text, {
                    parseMode: 'HTML',
                });

                if (result.success) {
                    sent++;
                }
            }

            logger.info(
                `📡 ${signal.direction} signal sent to ${sent}/${subscribers.length} subscriber(s) (skipped ${skipped})`
            );

            return ok(undefined);
        } catch (error) {
            logger.error('Failed to send trading signal:', error);
            return err(
                error instanceof Error
                    ? error
                    : new TelegramApiError(String(error))
            );
        }
    }

    async broadcastToSubscribers(text: string): Promise<Result<number>> {
        try {
            const subscribers = await this.subscriptionRepository.findAllActive();
            let sent = 0;

            for (const sub of subscribers) {
                const result = await this.sendMessage(sub.chatId, text, {
                    parseMode: 'Markdown',
                });

                if (result.success) {
                    sent++;
                }
            }

            logger.info(`Broadcast sent to ${sent} subscribers`);
            return ok(sent);
        } catch (error) {
            logger.error('Failed to broadcast:', error);
            return err(
                error instanceof Error
                    ? error
                    : new TelegramApiError(String(error))
            );
        }
    }

    async verifyBot(): Promise<boolean> {
        if (!this.bot) {
            return false;
        }

        try {
            const me = await this.bot.getMe();
            logger.info(`Telegram bot verified: @${me.username}`);
            return true;
        } catch (error) {
            logger.error('Failed to verify Telegram bot:', error);
            return false;
        }
    }

    isReady(): boolean {
        return this.ready && this.enabled && !this.dryRun;
    }

    /**
     * Get the underlying bot instance for advanced usage
     */
    getBot(): TelegramBot | null {
        return this.bot;
    }
}
