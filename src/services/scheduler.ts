import { twitterService } from './twitter';
import { performanceTracker } from './performanceTracker';

/**
 * Scheduler for automated tweets
 * - Daily stats at 9 AM UTC
 * - Performance updates for large trades after 24h
 */
export class TweetScheduler {
  private dailyStatsInterval: NodeJS.Timeout | null = null;
  private performanceCheckInterval: NodeJS.Timeout | null = null;
  private postedPerformanceUpdates: Set<string> = new Set();

  /**
   * Start the scheduler
   */
  start(): void {
    console.log('📅 Starting tweet scheduler...');

    // Post daily stats every 24 hours
    // Calculate time until next 9 AM UTC
    const now = new Date();
    const next9AM = new Date(now);
    next9AM.setUTCHours(9, 0, 0, 0);
    if (next9AM <= now) {
      next9AM.setUTCDate(next9AM.getUTCDate() + 1);
    }
    const msUntil9AM = next9AM.getTime() - now.getTime();

    // Schedule first run, then repeat every 24h
    setTimeout(() => {
      this.postDailyStats();
      this.dailyStatsInterval = setInterval(() => {
        this.postDailyStats();
      }, 24 * 60 * 60 * 1000);
    }, msUntil9AM);

    console.log(`   📊 Daily stats scheduled for 9 AM UTC (in ${Math.round(msUntil9AM / 1000 / 60)} minutes)`);

    // Check for performance updates every hour
    this.performanceCheckInterval = setInterval(() => {
      this.checkPerformanceUpdates();
    }, 60 * 60 * 1000);

    console.log('   📈 Performance updates: checking hourly');
    console.log('✅ Scheduler started!\n');
  }

  /**
   * Stop the scheduler
   */
  stop(): void {
    if (this.dailyStatsInterval) {
      clearInterval(this.dailyStatsInterval);
      this.dailyStatsInterval = null;
    }
    if (this.performanceCheckInterval) {
      clearInterval(this.performanceCheckInterval);
      this.performanceCheckInterval = null;
    }
    console.log('📅 Scheduler stopped');
  }

  /**
   * Post daily stats
   */
  private async postDailyStats(): Promise<void> {
    console.log('📊 Posting daily stats...');
    await twitterService.postDailyStats();
  }

  /**
   * Check for trades that are 24h+ old and post performance updates
   */
  private async checkPerformanceUpdates(): Promise<void> {
    console.log('📈 Checking for performance updates...');
    
    const topPerformers = await performanceTracker.getTopPerformers(3);
    
    for (const perf of topPerformers) {
      // Only post if:
      // 1. Trade is at least 24h old
      // 2. We haven't posted about it before
      // 3. It's a significant trade (>$100k) 
      // 4. Has significant price movement (>5% or <-5%)
      
      const msAge = Date.now() - perf.transaction.timestamp * 1000;
      const hoursOld = msAge / (1000 * 60 * 60);
      
      if (
        hoursOld >= 24 &&
        !this.postedPerformanceUpdates.has(perf.transaction.hash) &&
        perf.transaction.valueUSD >= 100000 &&
        Math.abs(perf.priceChangePercent) >= 5
      ) {
        await twitterService.postPerformanceUpdate(perf.transaction.hash);
        this.postedPerformanceUpdates.add(perf.transaction.hash);
        
        // Cleanup old entries
        if (this.postedPerformanceUpdates.size > 100) {
          const firstValue = this.postedPerformanceUpdates.values().next().value;
          if (firstValue) this.postedPerformanceUpdates.delete(firstValue);
        }
        
        // Only post one per check to avoid spam
        break;
      }
    }
  }
}

export const tweetScheduler = new TweetScheduler();
