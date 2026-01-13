import dotenv from 'dotenv';
import path from 'path';

// Load environment variables
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export interface Config {
    // Helius
    heliusApiKey: string;
    heliusRpcUrl: string;

    // MongoDB
    mongoUri: string;

    // Twitter
    twitter: {
        apiKey: string;
        apiSecret: string;
        accessToken: string;
        accessSecret: string;
        clientId?: string;
        clientSecret?: string;
        enabled: boolean;
    };

    // Whale Detection
    whaleThresholdSol: number;
    whaleThresholdUsd: number;
    whaleMinBalanceSol: number;
    whaleMinBalanceUsd: number;
    whaleWalletsSol: string[];

    // Tiered Alerts
    alertThresholdUsd: number;
    whaleCheckThresholdUsd: number;
    dbSaveThresholdUsd: number;

    // Bot Settings
    pollingIntervalMs: number;
    logLevel: string;
    dryRun: boolean;
}

function getEnvVar(key: string, required: boolean = true): string {
    const value = process.env[key];
    if (required && !value) {
        throw new Error(`Missing required environment variable: ${key}`);
    }
    return value || '';
}

function getEnvVarNumber(key: string, defaultValue: number): number {
    const value = process.env[key];
    if (!value) return defaultValue;
    const parsed = parseInt(value, 10);
    if (isNaN(parsed)) {
        throw new Error(`Environment variable ${key} must be a number`);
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

export function loadConfig(): Config {
    return {
        // Helius
        heliusApiKey: getEnvVar('HELIUS_API_KEY'),
        heliusRpcUrl: getEnvVar('HELIUS_RPC_URL', false) ||
            `https://mainnet.helius-rpc.com/?api-key=${getEnvVar('HELIUS_API_KEY')}`,

        // MongoDB
        mongoUri: getEnvVar('MONGO_URI'),

        // Twitter
        twitter: {
            apiKey: getEnvVar('TWITTER_API_KEY'),
            apiSecret: getEnvVar('TWITTER_API_SECRET'),
            accessToken: getEnvVar('TWITTER_ACCESS_TOKEN'),
            accessSecret: getEnvVar('TWITTER_ACCESS_SECRET'),
            clientId: getEnvVar('TWITTER_CLIENT_ID', false),
            clientSecret: getEnvVar('TWITTER_CLIENT_SECRET', false),
            enabled: getEnvVarBoolean('TWITTER_ENABLED', true),
        },

        // Whale Detection
        whaleThresholdSol: getEnvVarNumber('WHALE_THRESHOLD_SOL', 100),
        whaleThresholdUsd: getEnvVarNumber('WHALE_THRESHOLD_USD', 5000),
        whaleMinBalanceSol: getEnvVarNumber('WHALE_MIN_BALANCE_SOL', 1000),
        whaleMinBalanceUsd: getEnvVarNumber('WHALE_MIN_BALANCE_USD', 100000),
        whaleWalletsSol: getEnvVarArray('WHALE_WALLETS_SOL'),

        // Tiered Alerts
        alertThresholdUsd: getEnvVarNumber('ALERT_THRESHOLD_USD', 50000),
        whaleCheckThresholdUsd: getEnvVarNumber('WHALE_CHECK_THRESHOLD_USD', 100000),
        dbSaveThresholdUsd: getEnvVarNumber('DB_SAVE_THRESHOLD_USD', 1000),

        // Bot Settings
        pollingIntervalMs: getEnvVarNumber('POLLING_INTERVAL_MS', 30000),
        logLevel: getEnvVar('LOG_LEVEL', false) || 'info',
        dryRun: getEnvVarBoolean('DRY_RUN', false),
    };
}

// Singleton config instance
let configInstance: Config | null = null;

export function getConfig(): Config {
    if (!configInstance) {
        configInstance = loadConfig();
    }
    return configInstance;
}

export default getConfig;
