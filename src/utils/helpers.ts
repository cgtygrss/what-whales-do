/**
 * Utility functions for the whale tracker bot
 */

/**
 * Format a large number with appropriate suffixes (K, M, B)
 */
export function formatNumber(num: number): string {
    if (num >= 1_000_000_000) {
        return `${(num / 1_000_000_000).toFixed(2)}B`;
    }
    if (num >= 1_000_000) {
        return `${(num / 1_000_000).toFixed(2)}M`;
    }
    if (num >= 1_000) {
        return `${(num / 1_000).toFixed(2)}K`;
    }
    return num.toFixed(2);
}

/**
 * Format USD amount with dollar sign and proper formatting
 */
export function formatUsd(amount: number): string {
    return `$${formatNumber(amount)}`;
}

/**
 * Format SOL amount
 */
export function formatSol(amount: number): string {
    return `${formatNumber(amount)} SOL`;
}

/**
 * Truncate a wallet address for display
 */
export function truncateAddress(address: string, chars: number = 4): string {
    if (address.length <= chars * 2 + 3) return address;
    return `${address.slice(0, chars)}...${address.slice(-chars)}`;
}

/**
 * Generate a Solscan URL for a transaction
 */
export function getSolscanTxUrl(signature: string): string {
    return `https://solscan.io/tx/${signature}`;
}

/**
 * Generate a Solscan URL for a wallet
 */
export function getSolscanWalletUrl(address: string): string {
    return `https://solscan.io/account/${address}`;
}

/**
 * Sleep for a given number of milliseconds
 */
export function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Retry a function with exponential backoff
 */
export async function retryWithBackoff<T>(
    fn: () => Promise<T>,
    maxRetries: number = 3,
    baseDelayMs: number = 1000
): Promise<T> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
        try {
            return await fn();
        } catch (error) {
            lastError = error as Error;
            if (attempt < maxRetries - 1) {
                const delay = baseDelayMs * Math.pow(2, attempt);
                await sleep(delay);
            }
        }
    }

    throw lastError;
}

/**
 * Calculate time ago string from timestamp
 */
export function timeAgo(timestamp: Date): string {
    const seconds = Math.floor((Date.now() - timestamp.getTime()) / 1000);

    if (seconds < 60) return `${seconds}s ago`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
    return `${Math.floor(seconds / 86400)}d ago`;
}

/**
 * Get transaction type emoji
 */
export function getTransactionEmoji(type: string): string {
    switch (type.toUpperCase()) {
        case 'BUY':
            return '🟢';
        case 'SELL':
            return '🔴';
        case 'SWAP':
            return '🔄';
        default:
            return '💰';
    }
}

/**
 * Validate a Solana address
 */
export function isValidSolanaAddress(address: string): boolean {
    // Solana addresses are base58 encoded and typically 32-44 characters
    const base58Regex = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
    return base58Regex.test(address);
}
