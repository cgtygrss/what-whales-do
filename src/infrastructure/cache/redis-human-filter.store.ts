/**
 * Redis Human Transaction Filter Store
 * Persists anti-bot wallet behavior state in Redis for multi-instance consistency.
 */

import { createClient } from 'redis';
import {
    HumanFilterActivityRecord,
    HumanFilterWalletState,
    HumanTransactionFilterStateStore,
} from '../../application/services/human-transaction-filter.service';
import { RedisConfig } from '../../shared/types';
import logger from '../../shared/utils/logger';

const RECONNECT_RETRY_INTERVAL_MS = 30_000;
type RedisClient = ReturnType<typeof createClient>;

export class RedisHumanTransactionFilterStore implements HumanTransactionFilterStateStore {
    private client: RedisClient | null = null;
    private connected: boolean = false;
    private lastConnectAttemptMs: number = 0;

    constructor(private readonly config: RedisConfig) {}

    async connect(): Promise<boolean> {
        if (!this.config.enabled) {
            return false;
        }

        if (!this.config.url) {
            logger.warn('Redis is enabled but REDIS_URL is missing. Falling back to in-memory anti-bot state.');
            return false;
        }

        if (this.connected && this.client?.isOpen) {
            return true;
        }

        this.lastConnectAttemptMs = Date.now();

        try {
            const client = createClient({
                url: this.config.url,
                socket: {
                    connectTimeout: this.config.connectTimeoutMs,
                },
            });

            client.on('error', (error) => {
                this.connected = false;
                logger.warn('Redis client error (anti-bot state store):', error);
            });

            await client.connect();
            this.client = client;
            this.connected = true;

            logger.info('✅ Redis anti-bot state store connected');
            return true;
        } catch (error) {
            this.connected = false;
            this.client = null;
            logger.warn('Failed to connect Redis anti-bot state store, using in-memory fallback:', error);
            return false;
        }
    }

    async disconnect(): Promise<void> {
        if (!this.client) {
            return;
        }

        try {
            if (this.client.isOpen) {
                await this.client.quit();
            }
        } catch (error) {
            logger.warn('Error while disconnecting Redis anti-bot state store:', error);
        } finally {
            this.client = null;
            this.connected = false;
        }
    }

    isReady(): boolean {
        return this.connected && this.client?.isOpen === true;
    }

    async get(walletAddress: string): Promise<HumanFilterWalletState | null> {
        const client = await this.getClientOrNull();
        if (!client) {
            return null;
        }

        try {
            const value = await client.get(this.buildWalletKey(walletAddress));
            if (!value) {
                return null;
            }

            const parsed = JSON.parse(value) as unknown;
            if (!this.isValidWalletState(parsed)) {
                return null;
            }

            return parsed;
        } catch (error) {
            logger.warn('Failed to read anti-bot wallet state from Redis:', error);
            return null;
        }
    }

    async set(walletAddress: string, state: HumanFilterWalletState): Promise<void> {
        const client = await this.getClientOrNull();
        if (!client) {
            return;
        }

        try {
            const key = this.buildWalletKey(walletAddress);

            if (state.records.length === 0) {
                await client.del(key);
                return;
            }

            await client.set(key, JSON.stringify(state), {
                EX: this.config.antiBotStateTtlSeconds,
            });
        } catch (error) {
            logger.warn('Failed to write anti-bot wallet state to Redis:', error);
        }
    }

    private async getClientOrNull(): Promise<RedisClient | null> {
        if (this.client?.isOpen && this.connected) {
            return this.client;
        }

        if (!this.config.enabled) {
            return null;
        }

        const now = Date.now();
        const shouldRetry = now - this.lastConnectAttemptMs >= RECONNECT_RETRY_INTERVAL_MS;
        if (!shouldRetry && !this.client) {
            return null;
        }

        const connected = await this.connect();
        if (!connected || !this.client?.isOpen) {
            return null;
        }

        return this.client;
    }

    private buildWalletKey(walletAddress: string): string {
        return `${this.config.keyPrefix}:antibot:wallet:${walletAddress}`;
    }

    private isValidWalletState(value: unknown): value is HumanFilterWalletState {
        if (!value || typeof value !== 'object') {
            return false;
        }

        const candidate = value as HumanFilterWalletState;
        if (!Array.isArray(candidate.records) || typeof candidate.lastUpdatedMs !== 'number') {
            return false;
        }

        return candidate.records.every((record) => this.isValidActivityRecord(record));
    }

    private isValidActivityRecord(value: unknown): value is HumanFilterActivityRecord {
        if (!value || typeof value !== 'object') {
            return false;
        }

        const record = value as HumanFilterActivityRecord;
        return (
            typeof record.timestampMs === 'number'
            && typeof record.amountUsd === 'number'
            && (record.type === 'BUY' || record.type === 'SELL' || record.type === 'SWAP')
            && (record.tokenMint === undefined || typeof record.tokenMint === 'string')
        );
    }
}
