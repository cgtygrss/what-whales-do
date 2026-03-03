/**
 * Helius Webhook Manager
 * Manages webhook registration and lifecycle with Helius API
 * Uses direct HTTP calls for CommonJS compatibility
 */

import { HeliusTransactionType, WebhookRegistration } from './webhook.types';
import logger from '../../shared/utils/logger';

export interface WebhookManagerConfig {
    apiKey: string;
    webhookUrl: string;
    webhookSecret?: string;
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
    accountAddresses: string[];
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
    private registeredWebhookId: string | null = null;

    constructor(config: WebhookManagerConfig) {
        this.apiKey = config.apiKey;
        this.webhookUrl = config.webhookUrl;
        this.webhookSecret = config.webhookSecret;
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
     * Register a webhook to monitor Jupiter swaps
     */
    async registerJupiterWebhook(): Promise<WebhookRegistration> {
        try {
            logger.info('Registering Jupiter webhook with Helius...');

            const request: CreateWebhookRequest = {
                webhookURL: this.webhookUrl,
                accountAddresses: [JUPITER_PROGRAM_ID],
                transactionTypes: ['SWAP'] as HeliusTransactionType[],
                webhookType: 'enhanced',
                authHeader: this.webhookSecret,
            };

            const response = await this.heliusRequest<HeliusWebhook>(
                'POST',
                '/webhooks',
                request
            );

            this.registeredWebhookId = response.webhookID;

            const registration: WebhookRegistration = {
                webhookId: response.webhookID,
                webhookUrl: this.webhookUrl,
                accountAddresses: [JUPITER_PROGRAM_ID],
                transactionTypes: ['SWAP'],
                webhookType: 'enhanced',
                authHeader: this.webhookSecret,
            };

            logger.info(`✅ Webhook registered successfully: ${response.webhookID}`);
            return registration;
        } catch (error) {
            logger.error('Failed to register webhook:', error);
            throw error;
        }
    }

    /**
     * Register a webhook to monitor specific whale wallets
     */
    async registerWhaleWalletsWebhook(walletAddresses: string[]): Promise<WebhookRegistration> {
        if (walletAddresses.length === 0) {
            throw new Error('At least one wallet address is required');
        }

        try {
            logger.info(`Registering webhook for ${walletAddresses.length} whale wallets...`);

            const request: CreateWebhookRequest = {
                webhookURL: this.webhookUrl,
                accountAddresses: walletAddresses,
                transactionTypes: ['SWAP', 'TRANSFER'] as HeliusTransactionType[],
                webhookType: 'enhanced',
                authHeader: this.webhookSecret,
            };

            const response = await this.heliusRequest<HeliusWebhook>(
                'POST',
                '/webhooks',
                request
            );

            this.registeredWebhookId = response.webhookID;

            const registration: WebhookRegistration = {
                webhookId: response.webhookID,
                webhookUrl: this.webhookUrl,
                accountAddresses: walletAddresses,
                transactionTypes: ['SWAP', 'TRANSFER'],
                webhookType: 'enhanced',
                authHeader: this.webhookSecret,
            };

            logger.info(`✅ Whale wallets webhook registered: ${response.webhookID}`);
            return registration;
        } catch (error) {
            logger.error('Failed to register whale wallets webhook:', error);
            throw error;
        }
    }

    /**
     * Update webhook addresses
     */
    async updateWebhookAddresses(webhookId: string, addresses: string[]): Promise<void> {
        try {
            logger.info(`Updating webhook ${webhookId} with ${addresses.length} addresses`);

            await this.heliusRequest<HeliusWebhook>(
                'PUT',
                `/webhooks/${webhookId}`,
                { accountAddresses: addresses }
            );

            logger.info(`✅ Updated webhook addresses`);
        } catch (error) {
            logger.error('Failed to update webhook addresses:', error);
            throw error;
        }
    }

    /**
     * Get all registered webhooks
     */
    async getAllWebhooks(): Promise<WebhookRegistration[]> {
        try {
            const webhooks = await this.heliusRequest<HeliusWebhook[]>('GET', '/webhooks');

            return webhooks.map((wh: HeliusWebhook) => ({
                webhookId: wh.webhookID,
                webhookUrl: wh.webhookURL,
                accountAddresses: wh.accountAddresses || [],
                transactionTypes: wh.transactionTypes || [],
                webhookType: wh.webhookType as 'enhanced' | 'raw' | 'discord',
                authHeader: wh.authHeader,
            }));
        } catch (error) {
            logger.error('Failed to get webhooks:', error);
            throw error;
        }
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
     * Prefers whale-wallet mode when addresses are available (saves credits).
     * Falls back to Jupiter program monitoring otherwise.
     */
    async ensureWebhookRegistered(
        type: 'jupiter' | 'whales',
        whaleAddresses?: string[]
    ): Promise<WebhookRegistration> {
        // Check if webhook already exists for this URL
        const existing = await this.findWebhookByUrl(this.webhookUrl);

        if (existing) {
            logger.info(`Found existing webhook: ${existing.webhookId}`);
            this.registeredWebhookId = existing.webhookId;

            // If we have whale addresses and the existing webhook is Jupiter,
            // update it to use whale addresses instead (saves credits)
            if (
                type === 'whales' &&
                whaleAddresses &&
                whaleAddresses.length > 0 &&
                existing.accountAddresses.includes(JUPITER_PROGRAM_ID)
            ) {
                logger.info('🔄 Switching webhook from Jupiter program to whale wallets for credit efficiency');
                await this.updateWebhookAddresses(existing.webhookId, whaleAddresses);
                existing.accountAddresses = whaleAddresses;
            }

            return existing;
        }

        // Create new webhook based on type
        if (type === 'whales' && whaleAddresses && whaleAddresses.length > 0) {
            return this.registerWhaleWalletsWebhook(whaleAddresses);
        } else if (type === 'jupiter') {
            return this.registerJupiterWebhook();
        } else {
            // Fallback to Jupiter if no whale addresses
            logger.warn('No whale addresses provided, falling back to Jupiter program monitoring');
            return this.registerJupiterWebhook();
        }
    }

    /**
     * Add new whale addresses to an existing webhook.
     * Merges with existing addresses to avoid duplicates.
     */
    async addAddressesToWebhook(newAddresses: string[]): Promise<void> {
        if (!this.registeredWebhookId) {
            logger.warn('No registered webhook to add addresses to');
            return;
        }

        if (newAddresses.length === 0) return;

        try {
            // Get current webhook to merge addresses
            const existing = await this.findWebhookByUrl(this.webhookUrl);
            if (!existing) {
                logger.warn('Could not find existing webhook to update');
                return;
            }

            // Skip if it's monitoring Jupiter program (all addresses already covered)
            if (existing.accountAddresses.includes(JUPITER_PROGRAM_ID)) {
                logger.debug('Webhook is in Jupiter mode, no need to add individual addresses');
                return;
            }

            // Merge and deduplicate addresses
            const mergedAddresses = [...new Set([...existing.accountAddresses, ...newAddresses])];

            if (mergedAddresses.length === existing.accountAddresses.length) {
                logger.debug('All addresses already in webhook, no update needed');
                return;
            }

            const addedCount = mergedAddresses.length - existing.accountAddresses.length;
            logger.info(`➕ Adding ${addedCount} new whale address(es) to webhook`);

            await this.updateWebhookAddresses(this.registeredWebhookId, mergedAddresses);
            logger.info(`✅ Webhook now monitoring ${mergedAddresses.length} addresses`);
        } catch (error) {
            logger.error('Failed to add addresses to webhook:', error);
        }
    }

    /**
     * Get the current mode of the webhook (whale-wallets vs jupiter-program)
     */
    async getWebhookMode(): Promise<'whales' | 'jupiter' | 'none'> {
        if (!this.registeredWebhookId) return 'none';

        try {
            const existing = await this.findWebhookByUrl(this.webhookUrl);
            if (!existing) return 'none';
            if (existing.accountAddresses.includes(JUPITER_PROGRAM_ID)) return 'jupiter';
            return 'whales';
        } catch {
            return 'none';
        }
    }

    /**
     * Get the current registered webhook ID
     */
    getRegisteredWebhookId(): string | null {
        return this.registeredWebhookId;
    }
}
