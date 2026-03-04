# 🐋 What Whales Do - Solana Whale Tracker Bot

A production-ready bot that monitors Solana blockchain for whale activity using Helius API, saves identified whales to MongoDB, and posts alerts to Twitter/Telegram.

## Features

- 🔍 **Real-time Transaction Monitoring** - Tracks SWAP, BUY, and SELL operations on Solana
- 🐋 **Whale Detection** - Configurable thresholds for identifying large transactions
- 💾 **Whale Database** - Automatically saves and scores whale wallets in MongoDB
- 🐦 **Twitter Integration** - Posts engaging whale alerts with multiple templates
- 📱 **Telegram Bot** - Interactive bot with commands and real-time alerts
- 📡 **Webhook Mode** - Cost-efficient Helius webhooks (90%+ cost reduction!)
- 📊 **Statistics Tracking** - Monitors bot performance and activity
- 🔒 **Production Ready** - Docker, PM2, graceful shutdown, error handling

## Monitoring Modes

### 🎯 Webhook Mode (Recommended - Cost Efficient!)

Instead of polling every transaction, Helius pushes data directly to your server. This reduces API costs by 90%+.

**Requirements:**
- A publicly accessible server (or use ngrok for development)
- Set `WEBHOOK_PUBLIC_URL` in your `.env`

**How it works:**
1. Bot starts an Express server on `WEBHOOK_PORT`
2. Registers a webhook with Helius API
3. Helius sends transaction data to your `/webhook/helius` endpoint
4. Only whale-level transactions are processed

### 🔌 WebSocket Mode (Legacy)

Falls back to this mode if `WEBHOOK_PUBLIC_URL` is not configured. Higher cost but works without a public server.

## Prerequisites

- Node.js 18+ 
- MongoDB (local or Atlas)
- [Helius API Key](https://dev.helius.xyz/)
- Twitter API credentials (optional)
- Telegram Bot Token (optional)
- Public URL for webhook mode (ngrok, Railway, etc.)

## Quick Start

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment

Copy the example environment file and fill in your credentials:

```bash
cp .env.example .env
```

Edit `.env` with your API keys:

```env
HELIUS_API_KEY=your_helius_api_key
MONGO_URI=mongodb://localhost:27017/whale-tracker
TWITTER_API_KEY=your_twitter_api_key
TWITTER_API_SECRET=your_twitter_api_secret
TWITTER_ACCESS_TOKEN=your_access_token
TWITTER_ACCESS_SECRET=your_access_secret
```

### 3. Run the Bot

**Development mode:**
```bash
npm run dev
```

**Production mode:**
```bash
npm run build
npm start
```

## Configuration Options

| Variable | Description | Default |
|----------|-------------|---------|
| `HELIUS_API_KEY` | Your Helius API key | Required |
| `MONGO_URI` | MongoDB connection string | Required |
| `WEBHOOK_ENABLED` | Enable webhook mode | true |
| `WEBHOOK_PORT` | Port for webhook server | 3000 |
| `WEBHOOK_PUBLIC_URL` | Public URL for webhooks | - |
| `WEBHOOK_SECRET` | Auth secret for webhooks | - |
| `WEBHOOK_MIN_PROCESS_SOL` | Minimum SOL amount parsed by processor | 50 |
| `WEBHOOK_MIN_PROCESS_USD` | Minimum USD amount parsed by processor | 5000 |
| `WEBHOOK_TRANSACTION_TYPES` | Comma-separated Helius tx types | SWAP |
| `WEBHOOK_ACCOUNT_ADDRESSES` | Comma-separated monitored addresses (overrides default Jupiter program) | - |
| `ANTI_BOT_ENABLED` | Enable likely-bot suppression in processing | true |
| `ANTI_BOT_SCORE_THRESHOLD` | Bot score cutoff (higher = stricter) | 68 |
| `ANTI_BOT_MIN_SAMPLES` | Min wallet tx samples before bot blocking | 8 |
| `ANTI_BOT_WINDOW_MINUTES` | Rolling behavior window for bot scoring | 180 |
| `ANTI_BOT_MAX_SAMPLES` | Max samples stored per wallet in memory | 120 |
| `ANTI_BOT_SMALL_TRADE_USD` | USD threshold for small-trade bot signal | 10000 |
| `REDIS_ENABLED` | Enable Redis shared state for anti-bot filtering | false |
| `REDIS_URL` | Redis connection URL (`redis://host:6379`) | - |
| `REDIS_KEY_PREFIX` | Redis key namespace prefix | wwd |
| `REDIS_CONNECT_TIMEOUT_MS` | Redis connect timeout in ms | 5000 |
| `REDIS_ANTI_BOT_STATE_TTL_SECONDS` | TTL for anti-bot wallet behavior state | 21600 |
| `WHALE_THRESHOLD_SOL` | Minimum SOL for whale detection | 500 |
| `WHALE_THRESHOLD_USD` | Minimum USD for whale detection | 100000 |
| `TWITTER_ENABLED` | Enable/disable Twitter posting | false |
| `TELEGRAM_ENABLED` | Enable/disable Telegram bot | false |
| `DRY_RUN` | Log instead of posting | false |
| `LOG_LEVEL` | Logging verbosity | info |

### Scaling Recommendation

For single-instance deployments, in-memory anti-bot state is enough.

For multi-instance deployments (e.g. 1000+ users, autoscaling workers), enable Redis:

- `REDIS_ENABLED=true`
- `REDIS_URL=redis://your-redis-host:6379`

This keeps anti-bot wallet behavior state shared and consistent across all instances.

## Webhook Setup Guide

### For Development (using ngrok)

1. Install ngrok: `brew install ngrok` or [download](https://ngrok.com/)
2. Start ngrok: `ngrok http 3000`
3. Copy the https URL (e.g., `https://abc123.ngrok.io`)
4. Set in `.env`: `WEBHOOK_PUBLIC_URL=https://abc123.ngrok.io`
5. Run the bot: `npm run dev`

### For Production

1. Deploy to a server with a public IP/domain
2. Set `WEBHOOK_PUBLIC_URL` to your domain (e.g., `https://your-app.com`)
3. Ensure port 3000 (or your `WEBHOOK_PORT`) is accessible
4. The bot will automatically register the webhook with Helius

## Deployment

### Using Docker

```bash
# Build and run with Docker Compose
docker-compose up -d

# View logs
docker-compose logs -f whale-tracker
```

### Using PM2

```bash
# Build first
npm run build

# Start with PM2
pm2 start ecosystem.config.js --env production

# View status
pm2 status

# View logs
pm2 logs whale-tracker
```

## Project Structure

```
src/
├── index.ts                 # Main entry point
├── config/
│   └── index.ts             # Configuration loader
├── database/
│   ├── connection.ts        # MongoDB connection
│   └── models/
│       ├── whale.model.ts   # Whale schema
│       └── transaction.model.ts
├── services/
│   ├── helius.service.ts    # Helius API integration
│   ├── whale-detector.service.ts
│   ├── tweet-generator.service.ts
│   └── twitter.service.ts
├── repositories/
│   ├── whale.repository.ts
│   └── transaction.repository.ts
├── types/
│   └── index.ts             # TypeScript interfaces
└── utils/
    ├── logger.ts            # Winston logger
    └── helpers.ts           # Utility functions
```

## Whale Detection

The bot uses a scoring system to identify and track whales:

- **Volume Score (0-40)**: Based on total transaction volume
- **Frequency Score (0-30)**: Based on transaction count
- **Activity Score (0-30)**: Based on recent activity

A wallet with a score of 50+ is classified as a whale.

## Tweet Templates

The bot uses multiple tweet templates for variety:

- 🐋 Whale Alert templates
- 🔄 Swap-specific templates
- 🟢 Buy templates
- 🔴 Sell templates
- 🧵 Thread templates for detailed analysis

## Rate Limits

- **Helius Free Tier**: 10 requests/second
- **Twitter Free Tier**: 1,500 tweets/month

The bot respects these limits with built-in rate limiting.

## Troubleshooting

### MongoDB Connection Issues
- Ensure MongoDB is running
- Check your `MONGO_URI` connection string
- Verify network access (firewall, Atlas whitelist)

### Twitter Posting Fails
- Verify all 4 Twitter credentials are correct
- Ensure your app has Read and Write permissions
- Check if you've exceeded rate limits

### No Transactions Found
- Verify your Helius API key is valid
- Check the Helius dashboard for usage stats

## Telegram Integration

This project also supports a Telegram bot to receive whale alerts and control the bot remotely.

Add the following to your `.env`:

```env
TELEGRAM_ENABLED=true
TELEGRAM_BOT_TOKEN=your_telegram_bot_token
TELEGRAM_CHAT_ID=your_chat_id   # optional (the bot can discover it from messages if not set)
```

Commands supported via Telegram (send to your bot):
- `/start` - Welcome message
- `/help` - List of commands
- `/status` - Basic uptime and DB stats
- `/stats` - Detailed DB statistics
- `/last [n]` - Show the last n recent transactions (default 5, max 20)
- `/menu` - Open the interactive menu
- `/subscribe` - Subscribe this chat to alerts
- `/unsubscribe` - Unsubscribe this chat from alerts
- `/insights [days]` - Whale + profit intelligence dashboard (1-30 days)
- `/whales [days]` - Real whale wallets (bot-filtered)
- `/profits [days]` - High-profit wallets (estimated realized PnL)

Notes:
- The bot runs in polling mode by default (no webhooks), so just supply the bot token and start the app.
- For production it's recommended to provide `TELEGRAM_CHAT_ID` (a numeric chat id) to ensure alerts are sent to the correct chat.

## License

ISC
