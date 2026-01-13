# 🐋 Whale Wallet Tracker

A Node.js TypeScript application that monitors whale crypto wallets on **Ethereum** and **Solana** networks, and automatically posts to Twitter/X when large purchases (>$10,000) are detected.

## Features

- 🔍 **Multi-Chain Monitoring**: Tracks whale wallets on both Ethereum and Solana
- 💰 **Token Support**: Detects ERC20 tokens on Ethereum and SPL tokens on Solana
- 📈 **Price Fetching**: Gets real-time token prices from CoinGecko
- 🐦 **Twitter Integration**: Automatically posts whale alerts to Twitter/X
- ⚙️ **Configurable Threshold**: Set your own minimum USD value for alerts

## Project Structure

```
src/
├── index.ts                  # Main entry point
├── config/
│   └── index.ts              # Configuration management
├── services/
│   ├── blockchain.ts         # Ethereum monitoring (Alchemy + ethers.js)
│   ├── solanaBlockchain.ts   # Solana monitoring (@solana/web3.js)
│   ├── twitter.ts            # Twitter API integration
│   └── priceService.ts       # Token price fetching (CoinGecko)
└── types/
    └── index.ts              # TypeScript type definitions
```

## Prerequisites

- Node.js 18+ 
- npm or yarn
- Twitter Developer Account with API keys
- Alchemy API key (free tier works) for Ethereum
- Solana RPC URL (optional, defaults to public mainnet)

## Setup

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment Variables

Copy the example environment file and fill in your credentials:

```bash
cp .env.example .env
```

Edit `.env` with your credentials:

```env
# Twitter API Credentials
TWITTER_API_KEY=your_twitter_api_key
TWITTER_API_SECRET=your_twitter_api_secret
TWITTER_ACCESS_TOKEN=your_twitter_access_token
TWITTER_ACCESS_SECRET=your_twitter_access_secret

# Alchemy API Key (for Ethereum)
ALCHEMY_API_KEY=your_alchemy_api_key

# Solana RPC URL (optional - defaults to public mainnet)
SOLANA_RPC_URL=https://api.mainnet-beta.solana.com

# Whale tracking settings
WHALE_THRESHOLD_USD=10000

# Ethereum whale wallet addresses (comma-separated)
WHALE_WALLETS_ETH=0x28C6c06298d514Db089934071355E5743bf21d60,0x21a31Ee1afC51d94C2eFcCAa2092aD1028285549

# Solana whale wallet addresses (comma-separated)
WHALE_WALLETS_SOL=5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9
```

### 3. Get API Keys

#### Twitter API
1. Go to [Twitter Developer Portal](https://developer.twitter.com/en/portal/dashboard)
2. Create a new project and app
3. Enable OAuth 1.0a with Read and Write permissions
4. Generate API keys and access tokens

#### Alchemy API (for Ethereum)
1. Go to [Alchemy Dashboard](https://dashboard.alchemy.com/)
2. Create a new app for Ethereum Mainnet
3. Copy your API key

## Usage

### Development Mode

```bash
npm run dev
```

### Production Mode

```bash
npm run build
npm start
```

## Finding Whale Wallets

Here are some resources to find whale wallets to track:

### Ethereum
- [Etherscan Token Holders](https://etherscan.io/tokens) - Check top holders of any token
- [Whale Alert](https://whale-alert.io/) - Known whale movements
- [Arkham Intelligence](https://platform.arkhamintelligence.com/) - Wallet labeling

### Solana
- [Solscan Top Accounts](https://solscan.io/account) - Top Solana accounts
- [Step Finance](https://app.step.finance/) - Solana portfolio tracker
- [Birdeye](https://birdeye.so/) - Solana token analytics

### Example Whale Wallets

**Ethereum:**
```
# Binance Hot Wallet
0x28C6c06298d514Db089934071355E5743bf21d60

# Jump Trading
0x21a31Ee1afC51d94C2eFcCAa2092aD1028285549

# Wintermute
0x0000006daea1723962647b7e189d311d757fb793
```

**Solana:**
```
# Example Solana whale wallet
5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9
```

## Tweet Format

The bot uses **tiered tweet formats** based on transaction size for maximum engagement:

### Mega Whale ($1M+)
```
🚨🐋 MEGA WHALE ALERT ��🚨

🔥 MASSIVE MOVE 🔥

Ξ Ethereum
� Token: $USDC
💰 Amount: 1,000,000
💵 Value: $1,000,000
� Wallet: 🏦 Binance

🔗 https://etherscan.io/tx/0x...

🚨 This is HUGE! What's your take on $USDC? 👇

#Crypto #WhaleAlert #USDC #Ethereum #CryptoNews
```

### Large Whale ($500K+)
```
� WHALE ALERT �

⚡ BIG ACCUMULATION ⚡

◎ Solana | $SOL
💰 10,000 tokens
💵 Worth $500,000
🏷️ 🤖 Jump Trading

🔗 https://solscan.io/tx/...

Whales are loading up on $SOL... �

#SOL #WhaleAlert #Crypto
```

## Automated Features

### 📊 Daily Stats (9 AM UTC)
```
📊 Daily Whale Stats 📊

🎯 Trades Tracked: 47
✅ Profitable: 32 (68.1%)
📈 Avg Return: +4.2%
🚀 Best Trade: +45.2%
💀 Worst Trade: -12.3%

Should you follow whales? 🐋

Follow for real-time alerts!
```

### � Performance Updates (24h after trade)
```
📈 Whale Trade Update 📈

Remember that $BONK whale buy?

⏰ 24h later
� +15.3% PROFIT

Original buy: $250,000

Are whales always right? 🤔
```

## � Monetization Strategies

### 1. **Grow Your Audience First**
- Post consistently (the bot handles this automatically)
- Engage with replies to build community
- Use trending hashtags and cashtags
- Target 10K+ followers before monetizing

### 2. **Twitter/X Monetization**
- **Twitter Blue subscription sharing** (Ads Revenue)
- **Tips** via Twitter's tip jar
- **Super Follows** for premium content

### 3. **Affiliate Marketing**
- Partner with crypto exchanges (referral links)
- Promote trading tools and bots
- DeFi protocol partnerships

### 4. **Premium Features (Future)**
- Telegram/Discord premium groups
- Earlier alerts for paying subscribers
- Custom wallet tracking requests
- API access for developers

### 5. **Sponsored Content**
- Token/project promotions (be transparent!)
- Exchange partnerships
- Trading platform ads

### 6. **Data & Analytics**
- Sell aggregated whale data insights
- Weekly/monthly reports for institutions
- Custom analytics dashboards

## Configuration Options

| Variable | Description | Default |
|----------|-------------|---------|
| `WHALE_THRESHOLD_USD` | Minimum USD value to trigger alert | 10000 |
| `WHALE_WALLETS_ETH` | Comma-separated Ethereum wallet addresses | - |
| `WHALE_WALLETS_SOL` | Comma-separated Solana wallet addresses | - |
| `SOLANA_RPC_URL` | Solana RPC endpoint | Public mainnet |

## 🚀 Tips for Going Viral

1. **Known Wallet Labels** - Tweets showing "Binance" or "Jump Trading" get more engagement than anonymous addresses
2. **Big Numbers** - Mega whale alerts ($1M+) get the most retweets
3. **Performance Updates** - "Whale was RIGHT!" tweets generate discussion
4. **Timing** - Crypto Twitter is most active 9 AM - 12 PM UTC
5. **Engagement Questions** - Every tweet ends with a CTA asking for opinions
6. **Thread Potential** - Consider threading for mega whales with context

## License

MIT
