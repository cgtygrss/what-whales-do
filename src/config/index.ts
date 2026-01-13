import dotenv from 'dotenv';
import { Config } from '../types';

dotenv.config();

function getEnvVar(key: string, defaultValue?: string): string {
  const value = process.env[key];
  if (!value && defaultValue === undefined) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value || defaultValue!;
}

export const config: Config = {
  // Twitter OAuth 2.0 credentials
  twitterClientId: getEnvVar('TWITTER_CLIENT_ID', ''),
  twitterClientSecret: getEnvVar('TWITTER_CLIENT_SECRET', ''),
  twitterAccessToken: getEnvVar('TWITTER_ACCESS_TOKEN', ''),
  // Legacy OAuth 1.0a (optional)
  twitterApiKey: getEnvVar('TWITTER_API_KEY', ''),
  twitterApiSecret: getEnvVar('TWITTER_API_SECRET', ''),
  twitterAccessTokenOAuth1: getEnvVar('TWITTER_ACCESS_TOKEN_OAUTH1', ''),
  twitterAccessSecret: getEnvVar('TWITTER_ACCESS_SECRET', ''),
  // Blockchain
  alchemyApiKey: getEnvVar('ALCHEMY_API_KEY'),
  heliusApiKey: getEnvVar('HELIUS_API_KEY', ''),
  solanaRpcUrl: getEnvVar('SOLANA_RPC_URL', 'https://api.mainnet-beta.solana.com'),
  whaleThresholdUSD: parseInt(getEnvVar('WHALE_THRESHOLD_USD', '10000'), 10),
  whaleWalletsEth: getEnvVar('WHALE_WALLETS_ETH', '').split(',').filter(w => w.trim()),
  whaleWalletsSol: getEnvVar('WHALE_WALLETS_SOL', '').split(',').filter(w => w.trim()),
};

export default config;
