export type NetworkType = 'ethereum' | 'solana';

export interface WhaleTransaction {
  hash: string;
  from: string;
  to: string;
  tokenAddress: string;
  tokenSymbol: string;
  tokenName: string;
  amount: string;
  amountFormatted: number;
  valueUSD: number;
  timestamp: number;
  blockNumber: number;
  network: NetworkType;
}

export interface TokenInfo {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  priceUSD: number;
}

export interface WhaleWallet {
  address: string;
  label?: string;
}

export interface Config {
  // Twitter OAuth 2.0
  twitterClientId: string;
  twitterClientSecret: string;
  twitterAccessToken: string;  // OAuth 2.0 Bearer Token
  // Legacy OAuth 1.0a (optional fallback)
  twitterApiKey?: string;
  twitterApiSecret?: string;
  twitterAccessTokenOAuth1?: string;
  twitterAccessSecret?: string;
  // Blockchain
  alchemyApiKey: string;
  heliusApiKey: string;
  solanaRpcUrl: string;
  whaleThresholdUSD: number;
  whaleWalletsEth: string[];
  whaleWalletsSol: string[];
}
