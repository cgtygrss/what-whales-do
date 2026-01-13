import { TwitterApi } from 'twitter-api-v2';
import config from '../config';
import { WhaleTransaction } from '../types';
import { getWalletLabel } from '../data/whaleLabels';
import { performanceTracker } from './performanceTracker';
import { twitterOAuth2 } from './twitterAuth';

export class TwitterService {
  private client: TwitterApi | null = null;
  private tweetCount: number = 0;
  private useOAuth2: boolean = true;

  constructor() {
    // Check if OAuth 2.0 credentials are provided
    if (config.twitterClientId && config.twitterClientSecret) {
      this.useOAuth2 = true;
      console.log('🔐 Using OAuth 2.0 authentication');
    } else if (config.twitterApiKey && config.twitterApiSecret) {
      // Fallback to OAuth 1.0a
      this.useOAuth2 = false;
      this.client = new TwitterApi({
        appKey: config.twitterApiKey!,
        appSecret: config.twitterApiSecret!,
        accessToken: config.twitterAccessTokenOAuth1,
        accessSecret: config.twitterAccessSecret,
      });
      console.log('🔐 Using OAuth 1.0a authentication');
    }
  }

  /**
   * Get the authenticated client
   */
  private async getClient(): Promise<TwitterApi> {
    if (this.useOAuth2) {
      return await twitterOAuth2.getClient();
    }
    if (!this.client) {
      throw new Error('Twitter client not initialized');
    }
    return this.client;
  }

  /**
   * Get transaction explorer URL based on network
   */
  private getExplorerUrl(tx: WhaleTransaction): string {
    if (tx.network === 'solana') {
      return `https://solscan.io/tx/${tx.hash}`;
    }
    return `https://etherscan.io/tx/${tx.hash}`;
  }

  /**
   * Get network emoji
   */
  private getNetworkEmoji(network: string): string {
    return network === 'solana' ? '◎' : 'Ξ';
  }

  /**
   * Get tier based on transaction value
   */
  private getTier(valueUSD: number): 'mega' | 'large' | 'medium' | 'small' {
    if (valueUSD >= 1000000) return 'mega';
    if (valueUSD >= 500000) return 'large';
    if (valueUSD >= 100000) return 'medium';
    return 'small';
  }

  /**
   * Get urgency text for engagement
   */
  private getUrgencyText(tier: string): string {
    switch (tier) {
      case 'mega': return '🔥 MASSIVE MOVE 🔥';
      case 'large': return '⚡ BIG ACCUMULATION ⚡';
      case 'medium': return '👀 Notable Purchase';
      default: return '📊 Whale Activity';
    }
  }

  /**
   * Get call-to-action text for engagement
   */
  private getCallToAction(tier: string, tokenSymbol: string): string {
    const ctas = [
      `What do you think about $${tokenSymbol}? 👇`,
      `Is $${tokenSymbol} the next big play? 🤔`,
      `Whales are loading up on $${tokenSymbol}... 👀`,
      `Smart money is moving into $${tokenSymbol}`,
      `Follow for more whale alerts! 🐋`,
    ];
    
    if (tier === 'mega') {
      return `🚨 This is HUGE! What's your take on $${tokenSymbol}? 👇`;
    }
    
    return ctas[Math.floor(Math.random() * ctas.length)];
  }

  /**
   * Format a whale transaction into an engaging viral tweet
   */
  private formatTweet(tx: WhaleTransaction): string {
    const tier = this.getTier(tx.valueUSD);
    const label = getWalletLabel(tx.to, tx.network);
    
    const shortWallet = label 
      ? `${label.emoji} ${label.name}` 
      : `${tx.to.slice(0, 6)}...${tx.to.slice(-4)}`;
    
    const valueFormatted = tx.valueUSD.toLocaleString('en-US', {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: 0,
    });
    
    const amountFormatted = tx.amountFormatted.toLocaleString('en-US', {
      maximumFractionDigits: tx.amountFormatted < 1 ? 4 : 2,
    });

    const networkEmoji = this.getNetworkEmoji(tx.network);
    const networkName = tx.network === 'solana' ? 'Solana' : 'Ethereum';
    const explorerUrl = this.getExplorerUrl(tx);
    const urgency = this.getUrgencyText(tier);
    const cta = this.getCallToAction(tier, tx.tokenSymbol);

    // Different formats based on tier for variety
    if (tier === 'mega') {
      return `🚨🐋 MEGA WHALE ALERT 🐋🚨

${urgency}

${networkEmoji} ${networkName}
💎 Token: $${tx.tokenSymbol}
💰 Amount: ${amountFormatted}
💵 Value: ${valueFormatted}
🐳 Wallet: ${shortWallet}

🔗 ${explorerUrl}

${cta}

#Crypto #WhaleAlert #${tx.tokenSymbol} #${networkName} #CryptoNews`;
    }

    if (tier === 'large') {
      return `🐋 WHALE ALERT 🐋

${urgency}

${networkEmoji} ${networkName} | $${tx.tokenSymbol}
💰 ${amountFormatted} tokens
💵 Worth ${valueFormatted}
🏷️ ${shortWallet}

🔗 ${explorerUrl}

${cta}

#${tx.tokenSymbol} #WhaleAlert #Crypto`;
    }

    // Medium and small tiers
    return `🔔 Whale Activity Detected

${networkEmoji} $${tx.tokenSymbol} on ${networkName}

💰 ${amountFormatted} → ${valueFormatted}
🐳 ${shortWallet}

${explorerUrl}

${cta}

#Crypto #${tx.tokenSymbol}`;
  }

  /**
   * Format a performance update tweet
   */
  formatPerformanceTweet(
    tokenSymbol: string,
    priceChange: number,
    timeSince: string,
    originalValue: number
  ): string {
    const emoji = priceChange >= 0 ? '📈' : '📉';
    const changeText = priceChange >= 0 ? `+${priceChange.toFixed(2)}%` : `${priceChange.toFixed(2)}%`;
    const profitLoss = priceChange >= 0 ? 'PROFIT' : 'LOSS';
    
    return `${emoji} Whale Trade Update ${emoji}

Remember that $${tokenSymbol} whale buy?

⏰ ${timeSince} later
${emoji} ${changeText} ${profitLoss}

Original buy: $${originalValue.toLocaleString()}

Are whales always right? 🤔

#Crypto #WhaleAlert #${tokenSymbol}`;
  }

  /**
   * Format daily stats tweet
   */
  formatDailyStatsTweet(stats: {
    totalTracked: number;
    profitableCount: number;
    avgReturn: number;
    bestReturn: number;
    worstReturn: number;
  }): string {
    const winRate = stats.totalTracked > 0 
      ? ((stats.profitableCount / stats.totalTracked) * 100).toFixed(1)
      : '0';
    
    return `📊 Daily Whale Stats 📊

🎯 Trades Tracked: ${stats.totalTracked}
✅ Profitable: ${stats.profitableCount} (${winRate}%)
📈 Avg Return: ${stats.avgReturn.toFixed(2)}%
🚀 Best Trade: +${stats.bestReturn.toFixed(2)}%
💀 Worst Trade: ${stats.worstReturn.toFixed(2)}%

Should you follow whales? 🐋

Follow for real-time alerts!

#Crypto #WhaleAlert #TradingStats`;
  }

  /**
   * Post a whale transaction to Twitter
   */
  async postWhaleAlert(tx: WhaleTransaction): Promise<boolean> {
    try {
      const client = await this.getClient();
      const tweet = this.formatTweet(tx);
      const result = await client.v2.tweet(tweet);
      
      // Track the purchase for performance updates
      await performanceTracker.trackPurchase(tx);
      
      this.tweetCount++;
      console.log(`✅ Tweet #${this.tweetCount} posted! ID: ${result.data.id}`);
      console.log(`   Token: ${tx.tokenSymbol}, Value: $${tx.valueUSD.toLocaleString()}`);
      
      return true;
    } catch (error) {
      console.error('❌ Failed to post tweet:', error);
      return false;
    }
  }

  /**
   * Post performance update for a tracked transaction
   */
  async postPerformanceUpdate(txHash: string): Promise<boolean> {
    try {
      const client = await this.getClient();
      const perf = await performanceTracker.getPerformance(txHash);
      if (!perf) return false;

      const tweet = this.formatPerformanceTweet(
        perf.transaction.tokenSymbol,
        perf.priceChangePercent,
        perf.timeSincePurchase,
        perf.transaction.valueUSD
      );

      const result = await client.v2.tweet(tweet);
      console.log(`✅ Performance tweet posted! ID: ${result.data.id}`);
      
      return true;
    } catch (error) {
      console.error('❌ Failed to post performance tweet:', error);
      return false;
    }
  }

  /**
   * Post daily stats summary
   */
  async postDailyStats(): Promise<boolean> {
    try {
      const client = await this.getClient();
      const stats = await performanceTracker.getStats();
      if (stats.totalTracked === 0) return false;

      const tweet = this.formatDailyStatsTweet(stats);
      const result = await client.v2.tweet(tweet);
      
      console.log(`✅ Daily stats tweet posted! ID: ${result.data.id}`);
      return true;
    } catch (error) {
      console.error('❌ Failed to post daily stats:', error);
      return false;
    }
  }

  /**
   * Post a custom tweet
   */
  async postTweet(text: string): Promise<boolean> {
    try {
      const client = await this.getClient();
      const result = await client.v2.tweet(text);
      
      if (result.data && result.data.id) {
        console.log(`✅ Tweet posted! ID: ${result.data.id}`);
        return true;
      } else {
        console.error('❌ Tweet failed, no ID returned');
        return false;
      }
    } catch (error) {
      console.error('❌ Failed to post tweet:', error);
      return false;
    }
  }

  /**
   * Test Twitter connection
   */
  async testConnection(): Promise<boolean> {
    try {
      const client = await this.getClient();
      const user = await client.v2.me();
      console.log(`✅ Twitter connected as @${user.data.username}`);
      return true;
    } catch (error) {
      console.error('❌ Twitter connection failed:', error);
      return false;
    }
  }
}

export const twitterService = new TwitterService();
