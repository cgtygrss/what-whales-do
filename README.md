<img src="docs/portfolio-cover.webp" alt="Concept illustration for What Whales Do" width="180" align="right" />

# What Whales Do

Follow large Solana wallet transactions and turn on-chain activity into searchable records and timely alerts.

**TypeScript · Solana · Helius · MongoDB · Telegram**

<br clear="all" />

## Features

- 🔍 **Real-time Transaction Monitoring** - Tracks SWAP, BUY, and SELL operations on Solana
- 🐋 **Whale Detection** - Configurable thresholds for identifying large transactions
- 💾 **Whale Database** - Automatically saves and scores whale wallets in MongoDB
- 🐦 **Twitter Integration** - Posts engaging whale alerts with multiple templates
- 📊 **Statistics Tracking** - Monitors bot performance and activity
- Docker and PM2 configuration, graceful shutdown and error handling

## Prerequisites

- Node.js 18+ 
- MongoDB (local or Atlas)
- [Helius API Key](https://dev.helius.xyz/)
- Twitter API credentials (Developer Account)

## Quick Start

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment

Copy the example environment file and fill in your credentials:

```bash
touch .env
```

Edit `.env` with your API keys. The configuration loader requires all four Twitter credentials even when Twitter publishing is disabled. Telegram credentials are required when enabling Telegram alerts. The complete configuration is in [src/config/index.ts](src/config/index.ts).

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
| `WHALE_THRESHOLD_SOL` | Minimum SOL for whale detection | 100 |
| `WHALE_THRESHOLD_USD` | Minimum USD for whale detection | 5000 |
| `POLLING_INTERVAL_MS` | How often to check for transactions | 30000 |
| `TWITTER_ENABLED` | Enable/disable Twitter posting | true |
| `DRY_RUN` | Log tweets instead of posting | false |
| `LOG_LEVEL` | Logging verbosity (debug/info/warn/error) | info |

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

Notes:
- The bot runs in polling mode by default (no webhooks), so just supply the bot token and start the app.
- For production it's recommended to provide `TELEGRAM_CHAT_ID` (a numeric chat id) to ensure alerts are sent to the correct chat.

## Package metadata

The package declares ISC in `package.json`.
