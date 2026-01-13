/**
 * Known whale wallet labels for Ethereum and Solana
 * This adds credibility and engagement when users see famous wallets
 */

export const ETH_WHALE_LABELS: Record<string, { name: string; type: string; emoji: string }> = {
  // Exchanges
  '0x28c6c06298d514db089934071355e5743bf21d60': { name: 'Binance', type: 'Exchange', emoji: '🏦' },
  '0x21a31ee1afc51d94c2efccaa2092ad1028285549': { name: 'Binance', type: 'Exchange', emoji: '🏦' },
  '0xdfd5293d8e347dfe59e90efd55b2956a1343963d': { name: 'Binance', type: 'Exchange', emoji: '🏦' },
  '0x56eddb7aa87536c09ccc2793473599fd21a8b17f': { name: 'Binance', type: 'Exchange', emoji: '🏦' },
  '0x2faf487a4414fe77e2327f0bf4ae2a264a776ad2': { name: 'FTX', type: 'Exchange', emoji: '🏦' },
  '0x267be1c1d684f78cb4f6a176c4911b741e4ffdc0': { name: 'Kraken', type: 'Exchange', emoji: '🏦' },
  
  // Trading Firms
  '0x0000006daea1723962647b7e189d311d757fb793': { name: 'Wintermute', type: 'Market Maker', emoji: '🤖' },
  '0xdbf5e9c5206d0db70a90108bf936da60221dc080': { name: 'Wintermute', type: 'Market Maker', emoji: '🤖' },
  '0xf584f8728b874a6a5c7a8d4d387c9aae9172d621': { name: 'Jump Trading', type: 'Trading Firm', emoji: '📈' },
  '0x9507c04b10486547584c37bcbd931b2a4fee9a41': { name: 'Alameda Research', type: 'Trading Firm', emoji: '📈' },
  
  // VCs & Funds
  '0x0716a17fbaee714f1e6ab0f9d59edbc5f09815c0': { name: 'a16z', type: 'VC Fund', emoji: '💼' },
  '0x820f8728e32519b9c91b2406bfc82b1990a71df4': { name: 'Paradigm', type: 'VC Fund', emoji: '💼' },
  
  // Famous Individuals
  '0xab5801a7d398351b8be11c439e05c5b3259aec9b': { name: 'Vitalik Buterin', type: 'Founder', emoji: '👨‍💻' },
  '0x220866b1a2219f40e72f5c628b65d54268ca3a9d': { name: 'Justin Sun', type: 'Founder', emoji: '👨‍💻' },
  
  // DeFi Protocols
  '0x40ec5b33f54e0e8a33a975908c5ba1c14e5bbbdf': { name: 'Polygon Bridge', type: 'Bridge', emoji: '🌉' },
  '0x8eb8a3b98659cce290402893d0123abb75e3ab28': { name: 'Avalanche Bridge', type: 'Bridge', emoji: '🌉' },
};

export const SOL_WHALE_LABELS: Record<string, { name: string; type: string; emoji: string }> = {
  // Exchanges
  '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9': { name: 'Binance', type: 'Exchange', emoji: '🏦' },
  'H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS': { name: 'Coinbase', type: 'Exchange', emoji: '🏦' },
  '2ojv9BAiHUrvsm9gxDe7fJSzbNZSJcxZvf8dqmWGHG8S': { name: 'Binance', type: 'Exchange', emoji: '🏦' },
  '5VCwKtCXgCJ6kit5FybXjvriW3xELsFDhYrPSqtJNmcD': { name: 'FTX', type: 'Exchange', emoji: '🏦' },
  
  // Trading Firms
  'CuieVDEDtLo7FypA9SbLM9saXFdb1dsshEkyErMqkRQq': { name: 'Wintermute', type: 'Market Maker', emoji: '🤖' },
  'JCNCMFXo5M5qwUPg2Utu1u6YWp3MbygxqBsBeXXJfrw': { name: 'Jump Trading', type: 'Trading Firm', emoji: '📈' },
  
  // Famous wallets
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn': { name: 'Jito Staking', type: 'Staking', emoji: '🥩' },
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So': { name: 'Marinade', type: 'Staking', emoji: '🥩' },
};

/**
 * Get label for a wallet address
 */
export function getWalletLabel(address: string, network: 'ethereum' | 'solana'): { name: string; type: string; emoji: string } | null {
  const normalizedAddress = address.toLowerCase();
  
  if (network === 'ethereum') {
    return ETH_WHALE_LABELS[normalizedAddress] || null;
  }
  
  return SOL_WHALE_LABELS[address] || null;
}
