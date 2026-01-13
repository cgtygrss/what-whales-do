
import dotenv from 'dotenv';
import { TwitterApi } from 'twitter-api-v2';
import path from 'path';

// Load environment variables
dotenv.config({ path: path.join(__dirname, '../../.env') });

const apiKey = process.env.TWITTER_API_KEY!;
const apiSecret = process.env.TWITTER_API_SECRET!;
const accessToken = process.env.TWITTER_ACCESS_TOKEN!;
const accessSecret = process.env.TWITTER_ACCESS_SECRET!;

if (!apiKey || !apiSecret || !accessToken || !accessSecret) {
    console.error('❌ Missing Twitter API credentials in .env');
    process.exit(1);
}

const client = new TwitterApi({
    appKey: apiKey,
    appSecret: apiSecret,
    accessToken: accessToken,
    accessSecret: accessSecret,
});

const TWEET_TEXT = `📡 SYSTEM STATUS: ONLINE 🟢

🔍 MONITORING: #Solana Blockchain 24/7
🎯 TARGET: High-Value Whale Activity 🐋

⚡ Real-time Detection Active:
🔄 SWAPS | 🟢 BUYS | 🔴 SELLS

🌊 Tracking the tides. Watching the deep.

👇 Follow for instant alerts!

#Solana #DeFi #WhaleAlert #Crypto #Blockchain 🚀`;

async function postIntroTweet() {
    try {
        console.log('🐦 Posting intro tweet...');
        console.log(`📝 Content:\n${TWEET_TEXT}\n`);

        const result = await client.v2.tweet(TWEET_TEXT);

        console.log(`✅ Tweet posted successfully!`);
        console.log(`🔗 https://twitter.com/user/status/${result.data.id}`);
    } catch (error) {
        console.error('❌ Failed to post tweet:', error);
    }
}

postIntroTweet();