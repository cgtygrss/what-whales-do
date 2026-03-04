/**
 * In-Memory TTL Cache
 * Provides fast, key-based caching with automatic expiry.
 * Used to avoid redundant heavy DB queries and CPU-bound computations.
 */

import logger from '../../shared/utils/logger';

interface CacheEntry<T> {
    value: T;
    expiresAt: number;
}

export class MemoryCache {
    private store = new Map<string, CacheEntry<unknown>>();
    private cleanupInterval: ReturnType<typeof setInterval> | null = null;

    constructor(cleanupIntervalMs: number = 60_000) {
        this.cleanupInterval = setInterval(() => this.evictExpired(), cleanupIntervalMs);
        // Allow Node to exit even if interval is active
        if (this.cleanupInterval.unref) {
            this.cleanupInterval.unref();
        }
    }

    /**
     * Get a cached value, or compute + cache it if missing/expired.
     */
    async getOrSet<T>(key: string, ttlMs: number, factory: () => Promise<T>): Promise<T> {
        const existing = this.store.get(key) as CacheEntry<T> | undefined;
        if (existing && existing.expiresAt > Date.now()) {
            logger.debug(`Cache HIT: ${key}`);
            return existing.value;
        }

        logger.debug(`Cache MISS: ${key}`);
        const value = await factory();
        this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
        return value;
    }

    /**
     * Get a value if cached and not expired.
     */
    get<T>(key: string): T | undefined {
        const entry = this.store.get(key) as CacheEntry<T> | undefined;
        if (!entry || entry.expiresAt <= Date.now()) {
            if (entry) this.store.delete(key);
            return undefined;
        }
        return entry.value;
    }

    /**
     * Manually set a value with TTL.
     */
    set<T>(key: string, value: T, ttlMs: number): void {
        this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
    }

    /**
     * Invalidate a specific key.
     */
    delete(key: string): boolean {
        return this.store.delete(key);
    }

    /**
     * Invalidate all keys matching a prefix.
     */
    invalidatePrefix(prefix: string): number {
        let count = 0;
        for (const key of this.store.keys()) {
            if (key.startsWith(prefix)) {
                this.store.delete(key);
                count++;
            }
        }
        if (count > 0) {
            logger.debug(`Cache: invalidated ${count} entries with prefix "${prefix}"`);
        }
        return count;
    }

    /**
     * Clear all cached entries.
     */
    clear(): void {
        this.store.clear();
    }

    get size(): number {
        return this.store.size;
    }

    /**
     * Remove expired entries to free memory.
     */
    private evictExpired(): void {
        const now = Date.now();
        let evicted = 0;
        for (const [key, entry] of this.store.entries()) {
            if (entry.expiresAt <= now) {
                this.store.delete(key);
                evicted++;
            }
        }
        if (evicted > 0) {
            logger.debug(`Cache: evicted ${evicted} expired entries`);
        }
    }

    /**
     * Stop the background cleanup interval.
     */
    destroy(): void {
        if (this.cleanupInterval) {
            clearInterval(this.cleanupInterval);
            this.cleanupInterval = null;
        }
        this.store.clear();
    }
}
