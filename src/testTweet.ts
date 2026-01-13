/**
 * Test Tweet Script
 * Posts a test tweet to verify the Twitter connection
 * 
 * Usage: npx ts-node src/testTweet.ts
 */

import { twitterService } from './services/twitter';

async function main() {
  console.log('🐋 What Whales Do - Test Tweet\n');

  // Test connection first
  console.log('📱 Testing Twitter connection...');
  const connected = await twitterService.testConnection();
  
  if (!connected) {
    console.log('\n❌ Not connected. Run authentication first:');
    console.log('   npm run twitter-auth\n');
    process.exit(1);
  }

  // Post test tweet
  console.log('\n📝 Posting test tweet...\n');
  
  const tweet = `🐋 What Whales Do is now LIVE!

Tracking whale wallets on:
◎ Solana
Ξ Ethereum

🔔 Real-time alerts when whales buy $5K+ tokens

Follow for alpha! 👀

#Crypto #WhaleAlert #Solana #Ethereum`;

  console.log('---');
  console.log(tweet);
  console.log('---\n');

  const success = await twitterService.postTweet(tweet);
  
  if (success) {
    console.log('\n🎉 Test tweet posted successfully!');
    console.log('   Check your Twitter profile: https://twitter.com/whatwhalesdo');
  } else {
    console.log('\n❌ Failed to post tweet. Check the error above.');
  }
}

main().catch((error) => {
  console.error('Error:', error);
  process.exit(1);
});