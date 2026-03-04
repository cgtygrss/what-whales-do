/**
 * Helius Webhook Manager
 * Manages webhook registration and lifecycle with Helius API
 * Uses direct HTTP calls for CommonJS compatibility
 */

import { WebhookRegistration } from './webhook.types';
import logger from '../../shared/utils/logger';

export interface WebhookManagerConfig {
    apiKey: string;
    webhookUrl: string;
    webhookSecret?: string;
    accountAddresses?: string[];
    transactionTypes?: string[];
    /** Pre-seed the webhook ID to skip the list+hydrate flow on startup */
    cachedWebhookId?: string;
}

// Jupiter Aggregator v6 Program ID
const JUPITER_PROGRAM_ID = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';

// Helius API base URL
const HELIUS_API_BASE = 'https://api.helius.xyz/v0';

interface HeliusWebhook {
    webhookID: string;
    wallet: string;
    webhookURL: string;
    transactionTypes: string[];
    accountAddresses?: string[];
    webhookType: string;
    authHeader?: string;
}

interface CreateWebhookRequest {
    webhookURL: string;
    transactionTypes: string[];
    accountAddresses: string[];
    webhookType: string;
    authHeader?: string;
}

export class WebhookManager {
    private apiKey: string;
    private webhookUrl: string;
    private webhookSecret?: string;
    private accountAddresses: string[];
    private transactionTypes: string[];
    private registeredWebhookId: string | null = null;

    constructor(config: WebhookManagerConfig) {
        this.apiKey = config.apiKey;
        this.webhookUrl = config.webhookUrl;
        this.webhookSecret = config.webhookSecret;
        this.accountAddresses = this.normalizeAddresses(config.accountAddresses);
        this.transactionTypes = this.normalizeTransactionTypes(config.transactionTypes);

        // Pre-seed cached ID so ensureWebhookRegistered can take the fast path
        if (config.cachedWebhookId) {
            this.registeredWebhookId = config.cachedWebhookId;
            logger.info(`📌 Pre-seeded webhook ID from config: ${config.cachedWebhookId}`);
        }
    }

    private mapHeliusWebhook(wh: HeliusWebhook): WebhookRegistration {
        return {
            webhookId: wh.webhookID,
            webhookUrl: wh.webhookURL,
            accountAddresses: wh.accountAddresses || [],
            transactionTypes: wh.transactionTypes || [],
            webhookType: wh.webhookType as 'enhanced' | 'raw' | 'discord',
            authHeader: wh.authHeader,
        };
    }

    private async getWebhookDetailsSafe(webhookId: string): Promise<WebhookRegistration | null> {
        try {
            return await this.getWebhook(webhookId);
        } catch (error) {
            logger.warn(`Could not fetch detailed webhook ${webhookId}; using summary data for matching.`);
            return null;
        }
    }

    private normalizeAddresses(addresses?: string[]): string[] {
        if (!addresses || addresses.length === 0) {
            return [JUPITER_PROGRAM_ID];
        }

        return Array.from(new Set(addresses.map(address => address.trim()).filter(Boolean)));
    }

    private normalizeTransactionTypes(transactionTypes?: string[]): string[] {
        if (!transactionTypes || transactionTypes.length === 0) {
            return ['SWAP'];
        }

        return Array.from(
            new Set(
                transactionTypes
                    .map(type => type.trim().toUpperCase())
                    .filter(Boolean)
            )
        );
    }

    private buildCreateWebhookRequest(): CreateWebhookRequest {
        return {
            webhookURL: this.webhookUrl,
            accountAddresses: this.accountAddresses,
            transactionTypes: this.transactionTypes,
            webhookType: 'enhanced',
            authHeader: this.webhookSecret,
        };
    }

    private normalizeForCompare(values: string[], upperCase: boolean = false): string[] {
        return Array.from(
            new Set(
                values
                    .map(value => value.trim())
                    .filter(Boolean)
                    .map(value => (upperCase ? value.toUpperCase() : value))
            )
        ).sort();
    }

    private arraysEqual(left: string[], right: string[]): boolean {
        if (left.length !== right.length) {
            return false;
        }

        return left.every((value, index) => value === right[index]);
    }

    private isMatchingWebhook(webhook: WebhookRegistration): boolean {
        if (webhook.webhookType !== 'enhanced') {
            return false;
        }

        const expectedAddresses = this.normalizeForCompare(this.accountAddresses);
        const expectedTypes = this.normalizeForCompare(this.transactionTypes, true);

        const webhookAddresses = this.normalizeForCompare(webhook.accountAddresses || []);
        const webhookTypes = this.normalizeForCompare(webhook.transactionTypes || [], true);

        const authMatches = (webhook.authHeader || '') === (this.webhookSecret || '');

        return (
            authMatches &&
            this.arraysEqual(expectedAddresses, webhookAddresses) &&
            this.arraysEqual(expectedTypes, webhookTypes)
        );
    }

    /**
     * Make authenticated request to Helius API
     */
    private async heliusRequest<T>(
        method: 'GET' | 'POST' | 'PUT' | 'DELETE',
        endpoint: string,
        body?: unknown
    ): Promise<T> {
        const url = `${HELIUS_API_BASE}${endpoint}?api-key=${this.apiKey}`;

        const headers: Record<string, string> = {};
        const options: RequestInit = { method, headers };

        if (body) {
            headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify(body);
        }

        const response = await fetch(url, options);

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`Helius API error (${response.status}): ${errorText}`);
        }

        if (response.status === 204) {
            return undefined as any;
        }

        // Handle cases where response is empty or just text (like webhook delete returns "null" as body)
        const text = await response.text();
        if (!text || text === 'null') {
            return true as any;
        }

        try {
            return JSON.parse(text) as T;
        } catch (e) {
            return text as any;
        }
    }

    /**
     * Register a webhook with configured source-side filters
     */
    async registerJupiterWebhook(): Promise<WebhookRegistration> {
        try {
            logger.info('Registering filtered webhook with Helius...');

            const request = this.buildCreateWebhookRequest();

            const response = await this.heliusRequest<HeliusWebhook>(
                'POST',
                '/webhooks',
                request
            );

            this.registeredWebhookId = response.webhookID;

            const registration: WebhookRegistration = {
                webhookId: response.webhookID,
                webhookUrl: this.webhookUrl,
                accountAddresses: this.accountAddresses,
                transactionTypes: this.transactionTypes,
                webhookType: 'enhanced',
                authHeader: this.webhookSecret,
            };

            logger.info(
                `✅ Webhook registered successfully: ${response.webhookID} (types=${this.transactionTypes.join(',')}, addresses=${this.accountAddresses.length})`
            );
            return registration;
        } catch (error) {
            logger.error('Failed to register webhook:', error);
            throw error;
        }
    }



    /**
     * Get all registered webhooks
     */
    async getAllWebhooks(): Promise<WebhookRegistration[]> {
        try {
            const webhooks = await this.heliusRequest<HeliusWebhook[]>('GET', '/webhooks');

            return webhooks.map((wh: HeliusWebhook) => this.mapHeliusWebhook(wh));
        } catch (error) {
            logger.error('Failed to get webhooks:', error);
            throw error;
        }
    }

    /**
     * Get detailed webhook by ID.
     * Note: unlike GET /webhooks summary, this includes accountAddresses reliably.
     */
    async getWebhook(webhookId: string): Promise<WebhookRegistration> {
        const webhook = await this.heliusRequest<HeliusWebhook>('GET', `/webhooks/${webhookId}`);
        return this.mapHeliusWebhook(webhook);
    }

    /**
     * Find existing webhook by URL
     */
    async findWebhookByUrl(url: string): Promise<WebhookRegistration | null> {
        try {
            const webhooks = await this.getAllWebhooks();
            return webhooks.find(wh => wh.webhookUrl === url) || null;
        } catch (error) {
            logger.error('Failed to find webhook:', error);
            return null;
        }
    }

    /**
     * Delete a webhook
     */
    async deleteWebhook(webhookId: string): Promise<void> {
        try {
            logger.info(`Deleting webhook: ${webhookId}`);

            await this.heliusRequest<boolean>('DELETE', `/webhooks/${webhookId}`);

            if (this.registeredWebhookId === webhookId) {
                this.registeredWebhookId = null;
            }

            logger.info(`✅ Webhook deleted: ${webhookId}`);
        } catch (error) {
            logger.error('Failed to delete webhook:', error);
            throw error;
        }
    }

    /**
     * Delete all webhooks (cleanup)
     */
    async deleteAllWebhooks(): Promise<void> {
        try {
            const webhooks = await this.getAllWebhooks();

            for (const webhook of webhooks) {
                await this.deleteWebhook(webhook.webhookId);
            }

            logger.info(`✅ Deleted ${webhooks.length} webhooks`);
        } catch (error) {
            logger.error('Failed to delete all webhooks:', error);
            throw error;
        }
    }

    /**
     * Ensure webhook is registered, create if not exists.
     * Recreates mismatched hooks to enforce configured filters.
     *
     * Optimized flow:
     *  1. If we already know a webhookId (e.g. from env), verify it with a single GET.
     *  2. Only fall back to listing + hydrating all webhooks when the cached ID is stale/missing.
     *
     * This cuts Helius API management calls from N+2 per startup to just 1 in the normal case.
     */
    async ensureWebhookRegistered(): Promise<WebhookRegistration> {
        // ── Fast path: verify cached / env-provided ID with a single API call ──
        if (this.registeredWebhookId) {
            try {
                const existing = await this.getWebhook(this.registeredWebhookId);
                if (this.isMatchingWebhook(existing)) {
                    logger.info(`✅ Verified existing webhook via cached ID: ${this.registeredWebhookId} (1 API call)`);
                    return existing;
                }
                logger.warn(`Cached webhook ${this.registeredWebhookId} exists but filters don't match. Falling back to full scan.`);
            } catch {
                logger.warn(`Cached webhook ID ${this.registeredWebhookId} not found. Falling back to full scan.`);
            }
            this.registeredWebhookId = null;
        }

        // ── Slow path: list all + hydrate same-URL webhooks ──
        const allWebhooks = await this.getAllWebhooks();
        const sameUrlWebhooks = allWebhooks.filter(wh => wh.webhookUrl === this.webhookUrl);

        // Hydrate with per-ID details because summary endpoint can omit accountAddresses
        const sameUrlDetailed = await Promise.all(
            sameUrlWebhooks.map(async (webhook) => {
                const detailed = await this.getWebhookDetailsSafe(webhook.webhookId);
                return detailed || webhook;
            })
        );

        const matching = sameUrlDetailed.find(wh => this.isMatchingWebhook(wh));

        if (matching) {
            logger.info(`Found matching webhook: ${matching.webhookId}`);
            this.registeredWebhookId = matching.webhookId;

            const duplicates = sameUrlDetailed.filter(wh => wh.webhookId !== matching.webhookId);
            if (duplicates.length > 0) {
                logger.warn(
                    `Found ${duplicates.length} duplicate webhook(s) for same URL. Deleting duplicates to reduce credit usage.`
                );
                for (const duplicate of duplicates) {
                    await this.deleteWebhook(duplicate.webhookId);
                }
            }

            return matching;
        }

        if (sameUrlDetailed.length > 0) {
            logger.warn(
                `Found ${sameUrlDetailed.length} webhook(s) with outdated filters for URL ${this.webhookUrl}. Recreating with configured filters.`
            );
            for (const webhook of sameUrlDetailed) {
                await this.deleteWebhook(webhook.webhookId);
            }
        }

        return this.registerJupiterWebhook();
    }

    /**
     * Get the current registered webhook ID
     */
    getRegisteredWebhookId(): string | null {
        return this.registeredWebhookId;
    }
}
