import { WhaleTransaction } from '../types';
import { priceService } from '../services/priceService';

interface TrackedPurchase {
  transaction: WhaleTransaction;
  initialPrice: number;
  trackedAt: number;
}

interface PerformanceResult {
  transaction: WhaleTransaction;
  initialPrice: number;
  currentPrice: number;
  priceChangePercent: number;
  timeSincePurchase: string;
}

/**
 * Tracks whale purchases and their performance over time
 * This data can be used for "whale accuracy" tweets and engagement
 */
export class PerformanceTracker {
  private trackedPurchases: Map<string, TrackedPurchase> = new Map();
  private readonly MAX_TRACKED = 100; // Keep last 100 purchases

  /**
   * Add a new whale purchase to track
   */
  async trackPurchase(tx: WhaleTransaction): Promise<void> {
    // Get initial price
    let initialPrice = 0;
    if (tx.network === 'ethereum') {
      if (tx.tokenSymbol === 'ETH') {
        initialPrice = await priceService.getEthPriceUSD();
      } else {
        const tokenInfo = await priceService.getTokenInfo(tx.tokenAddress);
        initialPrice = tokenInfo.priceUSD;
      }
    } else {
      if (tx.tokenSymbol === 'SOL') {
        initialPrice = await priceService.getSolPriceUSD();
      } else {
        const tokenInfo = await priceService.getSolanaTokenInfo(tx.tokenAddress);
        initialPrice = tokenInfo.priceUSD;
      }
    }

    this.trackedPurchases.set(tx.hash, {
      transaction: tx,
      initialPrice,
      trackedAt: Date.now(),
    });

    // Cleanup old entries
    if (this.trackedPurchases.size > this.MAX_TRACKED) {
      const oldest = Array.from(this.trackedPurchases.entries())
        .sort((a, b) => a[1].trackedAt - b[1].trackedAt)[0];
      this.trackedPurchases.delete(oldest[0]);
    }
  }

  /**
   * Get performance of a specific purchase
   */
  async getPerformance(txHash: string): Promise<PerformanceResult | null> {
    const tracked = this.trackedPurchases.get(txHash);
    if (!tracked) return null;

    const tx = tracked.transaction;
    let currentPrice = 0;

    if (tx.network === 'ethereum') {
      if (tx.tokenSymbol === 'ETH') {
        currentPrice = await priceService.getEthPriceUSD();
      } else {
        const tokenInfo = await priceService.getTokenInfo(tx.tokenAddress);
        currentPrice = tokenInfo.priceUSD;
      }
    } else {
      if (tx.tokenSymbol === 'SOL') {
        currentPrice = await priceService.getSolPriceUSD();
      } else {
        const tokenInfo = await priceService.getSolanaTokenInfo(tx.tokenAddress);
        currentPrice = tokenInfo.priceUSD;
      }
    }

    const priceChangePercent = tracked.initialPrice > 0 
      ? ((currentPrice - tracked.initialPrice) / tracked.initialPrice) * 100 
      : 0;

    const timeSincePurchase = this.formatTimeDiff(Date.now() - tracked.trackedAt);

    return {
      transaction: tx,
      initialPrice: tracked.initialPrice,
      currentPrice,
      priceChangePercent,
      timeSincePurchase,
    };
  }

  /**
   * Get top performing whale purchases
   */
  async getTopPerformers(limit: number = 5): Promise<PerformanceResult[]> {
    const results: PerformanceResult[] = [];

    for (const [txHash] of this.trackedPurchases) {
      const perf = await this.getPerformance(txHash);
      if (perf) results.push(perf);
    }

    return results
      .sort((a, b) => b.priceChangePercent - a.priceChangePercent)
      .slice(0, limit);
  }

  /**
   * Get worst performing whale purchases
   */
  async getWorstPerformers(limit: number = 5): Promise<PerformanceResult[]> {
    const results: PerformanceResult[] = [];

    for (const [txHash] of this.trackedPurchases) {
      const perf = await this.getPerformance(txHash);
      if (perf) results.push(perf);
    }

    return results
      .sort((a, b) => a.priceChangePercent - b.priceChangePercent)
      .slice(0, limit);
  }

  /**
   * Format time difference
   */
  private formatTimeDiff(ms: number): string {
    const hours = Math.floor(ms / (1000 * 60 * 60));
    const days = Math.floor(hours / 24);

    if (days > 0) return `${days}d ${hours % 24}h`;
    if (hours > 0) return `${hours}h`;
    
    const minutes = Math.floor(ms / (1000 * 60));
    return `${minutes}m`;
  }

  /**
   * Get stats summary
   */
  async getStats(): Promise<{
    totalTracked: number;
    profitableCount: number;
    avgReturn: number;
    bestReturn: number;
    worstReturn: number;
  }> {
    const results: PerformanceResult[] = [];

    for (const [txHash] of this.trackedPurchases) {
      const perf = await this.getPerformance(txHash);
      if (perf) results.push(perf);
    }

    if (results.length === 0) {
      return { totalTracked: 0, profitableCount: 0, avgReturn: 0, bestReturn: 0, worstReturn: 0 };
    }

    const profitableCount = results.filter(r => r.priceChangePercent > 0).length;
    const avgReturn = results.reduce((sum, r) => sum + r.priceChangePercent, 0) / results.length;
    const bestReturn = Math.max(...results.map(r => r.priceChangePercent));
    const worstReturn = Math.min(...results.map(r => r.priceChangePercent));

    return {
      totalTracked: results.length,
      profitableCount,
      avgReturn,
      bestReturn,
      worstReturn,
    };
  }
}

export const performanceTracker = new PerformanceTracker();
