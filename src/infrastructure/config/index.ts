import dotenv from 'dotenv';
import path from 'path';
import { AppConfig } from '../../shared/types';
import { ConfigurationError } from '../../shared/errors';

// Load environment variables
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

function getEnvVar(key: string, required: boolean = true): string {
    const value = process.env[key];
    if (required && !value) {
        throw new ConfigurationError(`Missing required environment variable: ${key}`);
    }
    return value || '';
}

function getEnvVarNumber(key: string, defaultValue: number): number {
    const value = process.env[key];
    if (!value) return defaultValue;
    const parsed = Number(value);
    if (isNaN(parsed)) {
        throw new ConfigurationError(`Environment variable ${key} must be a number`);
    }
    return parsed;
}

function getEnvVarBoolean(key: string, defaultValue: boolean): boolean {
    const value = process.env[key];
    if (!value) return defaultValue;
    return value.toLowerCase() === 'true';
}

function getEnvVarArray(key: string): string[] {
    const value = process.env[key];
    if (!value) return [];
    return value.split(',').map(s => s.trim()).filter(s => s.length > 0);
}

let configInstance: AppConfig | null = null;

export function loadConfig(): AppConfig {
    if (configInstance) {
        return configInstance;
    }

    const heliusApiKey = getEnvVar('HELIUS_API_KEY');
    const webhookTransactionTypes = getEnvVarArray('WEBHOOK_TRANSACTION_TYPES');
    const webhookAccountAddresses = getEnvVarArray('WEBHOOK_ACCOUNT_ADDRESSES');

    configInstance = {
        // Helius
        heliusApiKey,
        heliusRpcUrl:
            getEnvVar('HELIUS_RPC_URL', false) ||
            `https://mainnet.helius-rpc.com/?api-key=${heliusApiKey}`,

        // MongoDB
        mongoUri: getEnvVar('MONGO_URI'),

        // Twitter
        twitter: {
            apiKey: getEnvVar('TWITTER_API_KEY', false),
            apiSecret: getEnvVar('TWITTER_API_SECRET', false),
            accessToken: getEnvVar('TWITTER_ACCESS_TOKEN', false),
            accessSecret: getEnvVar('TWITTER_ACCESS_SECRET', false),
            clientId: getEnvVar('TWITTER_CLIENT_ID', false),
            clientSecret: getEnvVar('TWITTER_CLIENT_SECRET', false),
            enabled: getEnvVarBoolean('TWITTER_ENABLED', false),
        },

        // Telegram
        telegram: {
            botToken: getEnvVar('TELEGRAM_BOT_TOKEN', false),
            chatId: getEnvVar('TELEGRAM_CHAT_ID', false),
            enabled: getEnvVarBoolean('TELEGRAM_ENABLED', false),
            adminChatIds: getEnvVarArray('TELEGRAM_ADMIN_CHAT_IDS'),
        },

        // Webhook (Helius)
        webhook: {
            enabled: getEnvVarBoolean('WEBHOOK_ENABLED', true),
            // Render (and similar PaaS) sets PORT env var — always prefer it
            port: getEnvVarNumber('PORT', getEnvVarNumber('WEBHOOK_PORT', 3000)),
            path: getEnvVar('WEBHOOK_PATH', false) || '/webhook/helius',
            publicUrl: getEnvVar('WEBHOOK_PUBLIC_URL', false) || '',
            secret: getEnvVar('WEBHOOK_SECRET', false) || undefined,
            minProcessSol: getEnvVarNumber('WEBHOOK_MIN_PROCESS_SOL', 50),
            minProcessUsd: getEnvVarNumber('WEBHOOK_MIN_PROCESS_USD', 5000),
            transactionTypes: webhookTransactionTypes.length > 0
                ? webhookTransactionTypes
                : ['SWAP'],
            accountAddresses: webhookAccountAddresses,
        },

        // Whale Detection (transaction-size based)
        whaleThresholdSol: getEnvVarNumber('WHALE_THRESHOLD_SOL', 500),
        whaleThresholdUsd: getEnvVarNumber('WHALE_THRESHOLD_USD', 100000),

        // Tiered Alerts
        alertThresholdUsd: getEnvVarNumber('ALERT_THRESHOLD_USD', 5000),
        dbSaveThresholdUsd: getEnvVarNumber('DB_SAVE_THRESHOLD_USD', 5000),

        // Bot Settings
        pollingIntervalMs: getEnvVarNumber('POLLING_INTERVAL_MS', 5000),
        logLevel: getEnvVar('LOG_LEVEL', false) || 'info',
        dryRun: getEnvVarBoolean('DRY_RUN', false),

        // Human-vs-bot transaction filtering
        antiBot: {
            enabled: getEnvVarBoolean('ANTI_BOT_ENABLED', true),
            scoreThreshold: getEnvVarNumber('ANTI_BOT_SCORE_THRESHOLD', 68),
            minSamples: getEnvVarNumber('ANTI_BOT_MIN_SAMPLES', 8),
            windowMinutes: getEnvVarNumber('ANTI_BOT_WINDOW_MINUTES', 180),
            maxSamples: getEnvVarNumber('ANTI_BOT_MAX_SAMPLES', 120),
            smallTradeUsd: getEnvVarNumber('ANTI_BOT_SMALL_TRADE_USD', 10000),
        },

        // Redis cache (shared anti-bot state across instances)
        redis: {
            enabled: getEnvVarBoolean('REDIS_ENABLED', false),
            url: getEnvVar('REDIS_URL', false) || undefined,
            keyPrefix: getEnvVar('REDIS_KEY_PREFIX', false) || 'wwd',
            connectTimeoutMs: getEnvVarNumber('REDIS_CONNECT_TIMEOUT_MS', 5000),
            antiBotStateTtlSeconds: getEnvVarNumber('REDIS_ANTI_BOT_STATE_TTL_SECONDS', 21600),
        },

        // Premium
        premium: {
            priceCents: getEnvVarNumber('PREMIUM_PRICE_CENTS', 999),
            currency: getEnvVar('PREMIUM_CURRENCY', false) || 'USD',
            periodDays: getEnvVarNumber('PREMIUM_PERIOD_DAYS', 30),
            walletAddress: getEnvVar('PREMIUM_WALLET_ADDRESS', false),
            trialDays: getEnvVarNumber('PREMIUM_TRIAL_DAYS', 7),
        },
    };

    return configInstance;
}

export function getConfig(): AppConfig {
    if (!configInstance) {
        return loadConfig();
    }
    return configInstance;
}

export function resetConfig(): void {
    configInstance = null;
}

export default { loadConfig, getConfig, resetConfig };
