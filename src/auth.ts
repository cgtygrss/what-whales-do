/**
 * Twitter OAuth 2.0 Authentication Script
 * Run this once to authenticate your Twitter account
 * 
 * Usage: npx ts-node src/auth.ts
 */

import { twitterOAuth2 } from './services/twitterAuth';

async function main() {
  console.log('🐋 What Whales Do - Twitter Authentication\n');
  
  try {
    await twitterOAuth2.authenticate();
    console.log('\n✅ Authentication complete!');
    console.log('   You can now run the bot with: npm run dev');
  } catch (error) {
    console.error('\n❌ Authentication failed:', error);
    process.exit(1);
  }
}

main();
