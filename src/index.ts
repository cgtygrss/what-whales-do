import { blockchainService } from './services/blockchain';
import { solanaBlockchainService } from './services/solanaBlockchain';
import { twitterService } from './services/twitter';
import { tweetScheduler } from './services/scheduler';

async function main() {
  console.log('🐋 Whale Wallet Tracker');
  console.log('=======================\n');

  // Test Twitter connection
  console.log('📱 Testing Twitter connection...');
  const twitterConnected = await twitterService.testConnection();
  
  if (!twitterConnected) {
    console.error('❌ Twitter connection failed. Please check your credentials.');
    console.log('   Continuing anyway - transactions will be logged but not tweeted.\n');
  }

  // Start blockchain monitoring for both networks
  console.log('\n--- Ethereum Network ---');
  await blockchainService.startMonitoring();
  
  console.log('\n--- Solana Network ---');
  await solanaBlockchainService.startMonitoring();

  // Start the tweet scheduler for daily stats and performance updates
  console.log('--- Tweet Scheduler ---');
  tweetScheduler.start();

  // Keep the process running
  console.log('\nPress Ctrl+C to stop.\n');
  
  // Handle graceful shutdown
  process.on('SIGINT', () => {
    console.log('\n👋 Shutting down whale tracker...');
    solanaBlockchainService.stopMonitoring();
    tweetScheduler.stop();
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    console.log('\n👋 Shutting down whale tracker...');
    solanaBlockchainService.stopMonitoring();
    tweetScheduler.stop();
    process.exit(0);
  });
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
