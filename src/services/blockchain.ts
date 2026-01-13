import { Alchemy, Network, AlchemySubscription } from 'alchemy-sdk';
import { ethers } from 'ethers';
import config from '../config';
import { WhaleTransaction } from '../types';
import { priceService } from './priceService';
import { twitterService } from './twitter';

// ERC20 Transfer event signature
const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

// Minimal ERC20 ABI for getting token info
const ERC20_ABI = [
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
];

export class BlockchainService {
  private alchemy: Alchemy;
  private provider: ethers.JsonRpcProvider;
  private trackedWallets: Set<string>;

  constructor() {
    this.alchemy = new Alchemy({
      apiKey: config.alchemyApiKey,
      network: Network.ETH_MAINNET,
    });

    this.provider = new ethers.JsonRpcProvider(
      `https://eth-mainnet.g.alchemy.com/v2/${config.alchemyApiKey}`
    );

    // Normalize wallet addresses to lowercase for comparison
    this.trackedWallets = new Set(
      config.whaleWalletsEth.map(w => w.toLowerCase())
    );
  }

  /**
   * Get token info from contract
   */
  private async getTokenInfo(tokenAddress: string): Promise<{ name: string; symbol: string; decimals: number }> {
    try {
      const contract = new ethers.Contract(tokenAddress, ERC20_ABI, this.provider);
      const [name, symbol, decimals] = await Promise.all([
        contract.name().catch(() => 'Unknown'),
        contract.symbol().catch(() => 'UNKNOWN'),
        contract.decimals().catch(() => 18),
      ]);
      return { name, symbol, decimals };
    } catch (error) {
      console.error(`Failed to get token info for ${tokenAddress}:`, error);
      return { name: 'Unknown', symbol: 'UNKNOWN', decimals: 18 };
    }
  }

  /**
   * Parse an ERC20 transfer log
   */
  private async parseTransferLog(log: any): Promise<WhaleTransaction | null> {
    try {
      // Decode the transfer event
      const from = '0x' + log.topics[1].slice(26);
      const to = '0x' + log.topics[2].slice(26);
      const amount = BigInt(log.data);
      
      // Check if this is a transfer TO a whale wallet (whale buying)
      if (!this.trackedWallets.has(to.toLowerCase())) {
        return null;
      }

      const tokenAddress = log.address;
      
      // Get token info
      const tokenInfo = await this.getTokenInfo(tokenAddress);
      
      // Calculate formatted amount
      const amountFormatted = Number(ethers.formatUnits(amount, tokenInfo.decimals));
      
      // Get token price
      const tokenPriceInfo = await priceService.getTokenInfo(
        tokenAddress,
        tokenInfo.symbol,
        tokenInfo.name,
        tokenInfo.decimals
      );
      
      const valueUSD = amountFormatted * tokenPriceInfo.priceUSD;

      // Only process if above threshold
      if (valueUSD < config.whaleThresholdUSD) {
        return null;
      }

      // Get block timestamp
      const block = await this.provider.getBlock(log.blockNumber);
      
      return {
        hash: log.transactionHash,
        from,
        to,
        tokenAddress,
        tokenSymbol: tokenInfo.symbol,
        tokenName: tokenInfo.name,
        amount: amount.toString(),
        amountFormatted,
        valueUSD,
        timestamp: block?.timestamp || Math.floor(Date.now() / 1000),
        blockNumber: log.blockNumber,
        network: 'ethereum',
      };
    } catch (error) {
      console.error('Error parsing transfer log:', error);
      return null;
    }
  }

  /**
   * Process a detected whale transaction
   */
  private async processWhaleTransaction(tx: WhaleTransaction): Promise<void> {
    console.log('\n🐋 ========== ETHEREUM WHALE DETECTED! ==========');
    console.log(`Token: ${tx.tokenName} (${tx.tokenSymbol})`);
    console.log(`Amount: ${tx.amountFormatted.toLocaleString()}`);
    console.log(`Value: $${tx.valueUSD.toLocaleString()}`);
    console.log(`Wallet: ${tx.to}`);
    console.log(`TX: https://etherscan.io/tx/${tx.hash}`);
    console.log('========================================\n');

    // Post to Twitter
    await twitterService.postWhaleAlert(tx);
  }

  /**
   * Start monitoring whale wallets for token transfers
   */
  async startMonitoring(): Promise<void> {
    if (this.trackedWallets.size === 0) {
      console.error('❌ No whale wallets configured. Add addresses to WHALE_WALLETS env variable.');
      return;
    }

    console.log('🚀 Starting whale wallet monitoring...');
    console.log(`📊 Threshold: $${config.whaleThresholdUSD.toLocaleString()}`);
    console.log(`👀 Watching ${this.trackedWallets.size} wallet(s):`);
    this.trackedWallets.forEach(wallet => console.log(`   - ${wallet}`));
    console.log('');

    // Set to track processed transactions to avoid duplicates
    const processedTxs = new Set<string>();

    // Subscribe to transactions for each wallet
    for (const walletAddress of this.trackedWallets) {
      this.alchemy.ws.on(
        {
          method: AlchemySubscription.MINED_TRANSACTIONS,
          addresses: [
            {
              to: walletAddress,
            },
          ],
          includeRemoved: false,
          hashesOnly: false,
        },
        async (tx: any) => {
          try {
            const txHash = tx.transaction.hash;
            
            // Skip if already processed
            if (processedTxs.has(txHash)) return;
            processedTxs.add(txHash);
            
            // Cleanup old transactions from set (keep last 1000)
            if (processedTxs.size > 1000) {
              const firstValue = processedTxs.values().next().value;
              if (firstValue) processedTxs.delete(firstValue);
            }

            // Get full transaction receipt to access logs
            const receipt = await this.provider.getTransactionReceipt(txHash);
            
            if (!receipt || !receipt.logs) {
              // Check for direct ETH transfer
              const value = BigInt(tx.transaction.value || '0');
              if (value > 0n) {
                const ethPrice = await priceService.getEthPriceUSD();
                const ethAmount = Number(ethers.formatEther(value));
                const valueUSD = ethAmount * ethPrice;

                if (valueUSD >= config.whaleThresholdUSD) {
                  const block = await this.provider.getBlock(tx.transaction.blockNumber);
                  
                  const whaleTransaction: WhaleTransaction = {
                    hash: txHash,
                    from: tx.transaction.from,
                    to: tx.transaction.to,
                    tokenAddress: '0x0000000000000000000000000000000000000000',
                    tokenSymbol: 'ETH',
                    tokenName: 'Ethereum',
                    amount: value.toString(),
                    amountFormatted: ethAmount,
                    valueUSD,
                    timestamp: block?.timestamp || Math.floor(Date.now() / 1000),
                    blockNumber: tx.transaction.blockNumber,
                    network: 'ethereum',
                  };

                  await this.processWhaleTransaction(whaleTransaction);
                }
              }
              return;
            }

            // Look for ERC20 transfer events
            for (const log of receipt.logs) {
              if (log.topics[0] === ERC20_TRANSFER_TOPIC && log.topics.length >= 3) {
                const whaleTransaction = await this.parseTransferLog(log);
                if (whaleTransaction) {
                  await this.processWhaleTransaction(whaleTransaction);
                }
              }
            }
          } catch (error) {
            console.error('Error processing transaction:', error);
          }
        }
      );
    }

    console.log('✅ Monitoring started! Waiting for whale transactions...\n');
  }

  /**
   * Add a new wallet to track
   */
  addWallet(address: string): void {
    this.trackedWallets.add(address.toLowerCase());
    console.log(`➕ Added wallet: ${address}`);
  }

  /**
   * Remove a wallet from tracking
   */
  removeWallet(address: string): void {
    this.trackedWallets.delete(address.toLowerCase());
    console.log(`➖ Removed wallet: ${address}`);
  }

  /**
   * Get list of tracked wallets
   */
  getTrackedWallets(): string[] {
    return Array.from(this.trackedWallets);
  }
}

export const blockchainService = new BlockchainService();
