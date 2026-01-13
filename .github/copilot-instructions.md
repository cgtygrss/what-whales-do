# Whale Wallet Tracker

This is a Node.js TypeScript application that tracks whale crypto wallets and posts to Twitter/X when large purchases are detected.

## Project Structure
- `src/` - Source code
  - `index.ts` - Main entry point
  - `services/` - Service modules
    - `blockchain.ts` - Blockchain monitoring
    - `twitter.ts` - Twitter API integration
    - `priceService.ts` - Token price fetching
  - `config/` - Configuration
  - `types/` - TypeScript types

## Environment Variables
Required environment variables in `.env`:
- `TWITTER_API_KEY` - Twitter API key
- `TWITTER_API_SECRET` - Twitter API secret
- `TWITTER_ACCESS_TOKEN` - Twitter access token
- `TWITTER_ACCESS_SECRET` - Twitter access token secret
- `ALCHEMY_API_KEY` - Alchemy API key for blockchain data
- `WHALE_THRESHOLD_USD` - Minimum USD value to trigger alert (default: 10000)

## Running the Project
```bash
npm install
npm run build
npm start
```

## Development
```bash
npm run dev
```
