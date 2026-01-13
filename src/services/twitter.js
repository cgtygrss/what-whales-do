import { TwitterApi } from 'twitter-api-v2';
import dotenv from 'dotenv';
import { WhaleTransaction } from '../db.js';
dotenv.config();
const client = new TwitterApi({
    appKey: process.env.TWITTER_APP_KEY || '',
    appSecret: process.env.TWITTER_APP_SECRET || '',
    accessToken: process.env.TWITTER_ACCESS_TOKEN || '',
    accessSecret: process.env.TWITTER_ACCESS_SECRET || '',
});
const rwClient = client.readWrite;
export const postWhaleAlerts = async () => {
    try {
        // Find unauthorized tweets
        const pendingTweets = await WhaleTransaction.find({ postedToTwitter: false }).limit(1); // Post one at a time to avoid spam/rate limits logic for this demo
        if (pendingTweets.length === 0)
            return;
        for (const tx of pendingTweets) {
            const message = formatTweet(tx);
            console.log("Posting tweet:", message);
            if (process.env.ENABLE_TWITTER_POSTING === 'true') {
                try {
                    await rwClient.v2.tweet(message);
                    console.log("Tweet sent!");
                    tx.postedToTwitter = true;
                    await tx.save();
                }
                catch (err) {
                    console.error("Failed to tweet", err);
                }
            }
            else {
                console.log("Twitter posting disabled in env (ENABLE_TWITTER_POSTING != true). Skipping actual API call.");
                // Mark as posted anyway to avoid loop in local dev
                // tx.postedToTwitter = true; 
                // await tx.save();
            }
        }
    }
    catch (error) {
        console.error("Error in twitter service:", error);
    }
};
const formatTweet = (tx) => {
    return `🚨 WHALE ALERT 🚨\n\n` +
        `Amount: $${tx.amount.toLocaleString()}\n` +
        `Token: ${tx.token}\n` +
        `Type: ${tx.type}\n` +
        `Description: ${tx.description}\n\n` +
        `https://solscan.io/tx/${tx.signature}\n\n` +
        `#Solana #WhaleAlert #Crypto`;
};
//# sourceMappingURL=twitter.js.map