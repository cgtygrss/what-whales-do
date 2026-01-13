import axios from 'axios';
import { TokenInfo, NetworkType } from '../types';

// Cache for token prices to avoid excessive API calls
const priceCache: Map<string, { price: number; timestamp: number }> = new Map();
const CACHE_TTL_MS = 60000; // 1 minute cache

// Common token addresses on Ethereum mainnet
const KNOWN_TOKENS_ETH: Record<string, { symbol: string; name: string; coingeckoId: string }> = {
  '0xdac17f958d2ee523a2206206994597c13d831ec7': { symbol: 'USDT', name: 'Tether', coingeckoId: 'tether' },
  '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': { symbol: 'USDC', name: 'USD Coin', coingeckoId: 'usd-coin' },
  '0x6b175474e89094c44da98b954eedeac495271d0f': { symbol: 'DAI', name: 'Dai', coingeckoId: 'dai' },
  '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599': { symbol: 'WBTC', name: 'Wrapped Bitcoin', coingeckoId: 'wrapped-bitcoin' },
  '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2': { symbol: 'WETH', name: 'Wrapped Ether', coingeckoId: 'weth' },
  '0x1f9840a85d5af5bf1d1762f925bdaddc4201f984': { symbol: 'UNI', name: 'Uniswap', coingeckoId: 'uniswap' },
  '0x514910771af9ca656af840dff83e8264ecf986ca': { symbol: 'LINK', name: 'Chainlink', coingeckoId: 'chainlink' },
  '0x7d1afa7b718fb893db30a3abc0cfc608aacfebb0': { symbol: 'MATIC', name: 'Polygon', coingeckoId: 'matic-network' },
  '0x95ad61b0a150d79219dcf64e1e6cc01f0b64c4ce': { symbol: 'SHIB', name: 'Shiba Inu', coingeckoId: 'shiba-inu' },
  '0x4d224452801aced8b2f0aebe155379bb5d594381': { symbol: 'APE', name: 'ApeCoin', coingeckoId: 'apecoin' },
};

// Common token addresses on Solana
const KNOWN_TOKENS_SOL: Record<string, { symbol: string; name: string; coingeckoId: string; decimals: number }> = {
  'so11111111111111111111111111111111111111112': { symbol: 'SOL', name: 'Wrapped SOL', coingeckoId: 'solana', decimals: 9 },
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': { symbol: 'USDC', name: 'USD Coin', coingeckoId: 'usd-coin', decimals: 6 },
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB': { symbol: 'USDT', name: 'Tether', coingeckoId: 'tether', decimals: 6 },
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So': { symbol: 'mSOL', name: 'Marinade Staked SOL', coingeckoId: 'msol', decimals: 9 },
  '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs': { symbol: 'ETH', name: 'Wrapped Ethereum', coingeckoId: 'ethereum', decimals: 8 },
  'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263': { symbol: 'BONK', name: 'Bonk', coingeckoId: 'bonk', decimals: 5 },
  'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN': { symbol: 'JUP', name: 'Jupiter', coingeckoId: 'jupiter-exchange-solana', decimals: 6 },
  '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr': { symbol: 'POPCAT', name: 'Popcat', coingeckoId: 'popcat', decimals: 9 },
  'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm': { symbol: 'WIF', name: 'dogwifhat', coingeckoId: 'dogwifcoin', decimals: 6 },
};

export class PriceService {
  private readonly coingeckoBaseUrl = 'https://api.coingecko.com/api/v3';

  /**
   * Get token price in USD from CoinGecko
   */
  async getTokenPriceUSD(tokenAddress: string): Promise<number> {
    const normalizedAddress = tokenAddress.toLowerCase();

    // Check cache first
    const cached = priceCache.get(normalizedAddress);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      return cached.price;
    }

    try {
      // Try CoinGecko API
      const response = await axios.get(
        `${this.coingeckoBaseUrl}/simple/token_price/ethereum`,
        {
          params: {
            contract_addresses: normalizedAddress,
            vs_currencies: 'usd',
          },
        }
      );

      const price = response.data[normalizedAddress]?.usd || 0;
      
      // Cache the result
      priceCache.set(normalizedAddress, { price, timestamp: Date.now() });
      
      return price;
    } catch (error) {
      console.error(`Failed to fetch price for token ${tokenAddress}:`, error);
      return 0;
    }
  }

  /**
   * Get ETH price in USD
   */
  async getEthPriceUSD(): Promise<number> {
    const cached = priceCache.get('eth');
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      return cached.price;
    }

    try {
      const response = await axios.get(
        `${this.coingeckoBaseUrl}/simple/price`,
        {
          params: {
            ids: 'ethereum',
            vs_currencies: 'usd',
          },
        }
      );

      const price = response.data.ethereum?.usd || 0;
      priceCache.set('eth', { price, timestamp: Date.now() });
      
      return price;
    } catch (error) {
      console.error('Failed to fetch ETH price:', error);
      return 0;
    }
  }

  /**
   * Get SOL price in USD
   */
  async getSolPriceUSD(): Promise<number> {
    const cached = priceCache.get('sol');
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      return cached.price;
    }

    try {
      const response = await axios.get(
        `${this.coingeckoBaseUrl}/simple/price`,
        {
          params: {
            ids: 'solana',
            vs_currencies: 'usd',
          },
        }
      );

      const price = response.data.solana?.usd || 0;
      priceCache.set('sol', { price, timestamp: Date.now() });
      
      return price;
    } catch (error) {
      console.error('Failed to fetch SOL price:', error);
      return 0;
    }
  }

  /**
   * Get Solana token price in USD from CoinGecko
   */
  async getSolanaTokenPriceUSD(tokenAddress: string): Promise<number> {
    // Check cache first
    const cached = priceCache.get(tokenAddress);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      return cached.price;
    }

    // Check if it's a known token with coingecko ID
    const knownToken = KNOWN_TOKENS_SOL[tokenAddress];
    if (knownToken) {
      try {
        const response = await axios.get(
          `${this.coingeckoBaseUrl}/simple/price`,
          {
            params: {
              ids: knownToken.coingeckoId,
              vs_currencies: 'usd',
            },
          }
        );

        const price = response.data[knownToken.coingeckoId]?.usd || 0;
        priceCache.set(tokenAddress, { price, timestamp: Date.now() });
        return price;
      } catch (error) {
        console.error(`Failed to fetch price for Solana token ${tokenAddress}:`, error);
      }
    }

    // Try CoinGecko API with Solana contract address
    try {
      const response = await axios.get(
        `${this.coingeckoBaseUrl}/simple/token_price/solana`,
        {
          params: {
            contract_addresses: tokenAddress,
            vs_currencies: 'usd',
          },
        }
      );

      const price = response.data[tokenAddress]?.usd || 0;
      priceCache.set(tokenAddress, { price, timestamp: Date.now() });
      return price;
    } catch (error) {
      console.error(`Failed to fetch price for Solana token ${tokenAddress}:`, error);
      return 0;
    }
  }

  /**
   * Get token info including price (for Ethereum)
   */
  async getTokenInfo(tokenAddress: string, symbol?: string, name?: string, decimals?: number): Promise<TokenInfo> {
    const normalizedAddress = tokenAddress.toLowerCase();
    const knownToken = KNOWN_TOKENS_ETH[normalizedAddress];
    
    const priceUSD = await this.getTokenPriceUSD(tokenAddress);

    return {
      address: tokenAddress,
      symbol: symbol || knownToken?.symbol || 'UNKNOWN',
      name: name || knownToken?.name || 'Unknown Token',
      decimals: decimals || 18,
      priceUSD,
    };
  }

  /**
   * Get Solana token info including price
   */
  async getSolanaTokenInfo(tokenAddress: string, symbol?: string, name?: string, decimals?: number): Promise<TokenInfo> {
    const knownToken = KNOWN_TOKENS_SOL[tokenAddress];
    
    const priceUSD = await this.getSolanaTokenPriceUSD(tokenAddress);

    return {
      address: tokenAddress,
      symbol: symbol || knownToken?.symbol || 'UNKNOWN',
      name: name || knownToken?.name || 'Unknown Token',
      decimals: decimals || knownToken?.decimals || 9,
      priceUSD,
    };
  }
}

export const priceService = new PriceService();
