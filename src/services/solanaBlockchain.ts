import { 
  Connection, 
  PublicKey, 
  ConfirmedSignatureInfo,
  ParsedTransactionWithMeta,
} from '@solana/web3.js';
import config from '../config';
import { WhaleTransaction } from '../types';
import { priceService } from './priceService';
import { twitterService } from './twitter';

// Native SOL mint address
const NATIVE_SOL_MINT = 'So11111111111111111111111111111111111111112';

// SPL Token Program ID
const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

export class SolanaBlockchainService {
  private connection: Connection;
  private trackedWallets: Set<string>;
  private processedSignatures: Set<string>;
  private pollingInterval: NodeJS.Timeout | null = null;
  private lastSignatures: Map<string, string> = new Map();

  constructor() {
    this.connection = new Connection(config.solanaRpcUrl, 'confirmed');
    this.trackedWallets = new Set(config.whaleWalletsSol);
    this.processedSignatures = new Set();
  }

  /**
   * Parse a Solana transaction for token transfers
   */
  private async parseTransaction(
    tx: ParsedTransactionWithMeta,
    signature: string,
    walletAddress: string
  ): Promise<WhaleTransaction | null> {
    try {
      if (!tx || !tx.meta || tx.meta.err) return null;

      const preBalances = tx.meta.preTokenBalances || [];
      const postBalances = tx.meta.postTokenBalances || [];

      // Check for token transfers to the tracked wallet
      for (const postBalance of postBalances) {
        if (!postBalance.owner || postBalance.owner !== walletAddress) continue;

        const preBalance = preBalances.find(
          (pre) => pre.accountIndex === postBalance.accountIndex
        );

        const preAmount = preBalance?.uiTokenAmount?.uiAmount || 0;
        const postAmount = postBalance.uiTokenAmount?.uiAmount || 0;
        const difference = postAmount - preAmount;

        // Only process incoming transfers (positive difference)
        if (difference <= 0) continue;

        const mint = postBalance.mint;
        const decimals = postBalance.uiTokenAmount?.decimals || 9;

        // Get token info and price
        const tokenInfo = await priceService.getSolanaTokenInfo(mint);
        const valueUSD = difference * tokenInfo.priceUSD;

        // Only process if above threshold
        if (valueUSD < config.whaleThresholdUSD) continue;

        // Try to find the sender
        let fromAddress = 'Unknown';
        for (const preBalance of preBalances) {
          if (preBalance.mint === mint && preBalance.owner !== walletAddress) {
            const preAmt = preBalance.uiTokenAmount?.uiAmount || 0;
            const matchingPost = postBalances.find(
              (post) => post.accountIndex === preBalance.accountIndex
            );
            const postAmt = matchingPost?.uiTokenAmount?.uiAmount || 0;
            if (postAmt < preAmt) {
              fromAddress = preBalance.owner || 'Unknown';
              break;
            }
          }
        }

        return {
          hash: signature,
          from: fromAddress,
          to: walletAddress,
          tokenAddress: mint,
          tokenSymbol: tokenInfo.symbol,
          tokenName: tokenInfo.name,
          amount: (difference * Math.pow(10, decimals)).toString(),
          amountFormatted: difference,
          valueUSD,
          timestamp: tx.blockTime || Math.floor(Date.now() / 1000),
          blockNumber: tx.slot,
          network: 'solana',
        };
      }

      // Check for native SOL transfers
      const accountKeys = tx.transaction.message.accountKeys;
      const walletIndex = accountKeys.findIndex(
        (key) => key.pubkey.toString() === walletAddress
      );

      if (walletIndex !== -1) {
        const preSolBalance = tx.meta.preBalances[walletIndex];
        const postSolBalance = tx.meta.postBalances[walletIndex];
        const difference = (postSolBalance - preSolBalance) / 1e9; // Convert lamports to SOL

        if (difference > 0) {
          const solPrice = await priceService.getSolPriceUSD();
          const valueUSD = difference * solPrice;

          if (valueUSD >= config.whaleThresholdUSD) {
            // Find sender (account with decreased balance)
            let fromAddress = 'Unknown';
            for (let i = 0; i < accountKeys.length; i++) {
              if (i !== walletIndex) {
                const preBal = tx.meta.preBalances[i];
                const postBal = tx.meta.postBalances[i];
                if (postBal < preBal) {
                  fromAddress = accountKeys[i].pubkey.toString();
                  break;
                }
              }
            }

            return {
              hash: signature,
              from: fromAddress,
              to: walletAddress,
              tokenAddress: NATIVE_SOL_MINT,
              tokenSymbol: 'SOL',
              tokenName: 'Solana',
              amount: (difference * 1e9).toString(),
              amountFormatted: difference,
              valueUSD,
              timestamp: tx.blockTime || Math.floor(Date.now() / 1000),
              blockNumber: tx.slot,
              network: 'solana',
            };
          }
        }
      }

      return null;
    } catch (error) {
      console.error('Error parsing Solana transaction:', error);
      return null;
    }
  }

  /**
   * Process a detected whale transaction
   */
  private async processWhaleTransaction(tx: WhaleTransaction): Promise<void> {
    console.log('\n🐋 ========== SOLANA WHALE DETECTED! ==========');
    console.log(`Token: ${tx.tokenName} (${tx.tokenSymbol})`);
    console.log(`Amount: ${tx.amountFormatted.toLocaleString()}`);
    console.log(`Value: $${tx.valueUSD.toLocaleString()}`);
    console.log(`Wallet: ${tx.to}`);
    console.log(`TX: https://solscan.io/tx/${tx.hash}`);
    console.log('===============================================\n');

    // Post to Twitter
    await twitterService.postWhaleAlert(tx);
  }

  /**
   * Poll a single wallet for new transactions
   */
  private async pollWallet(walletAddress: string): Promise<void> {
    try {
      const pubkey = new PublicKey(walletAddress);
      const lastSig = this.lastSignatures.get(walletAddress);

      const options: { limit: number; until?: string } = { limit: 10 };
      if (lastSig) {
        options.until = lastSig;
      }

      const signatures = await this.connection.getSignaturesForAddress(pubkey, options);

      if (signatures.length === 0) return;

      // Update last signature for next poll
      this.lastSignatures.set(walletAddress, signatures[0].signature);

      // Process new transactions (skip if we've seen them)
      for (const sigInfo of signatures) {
        if (this.processedSignatures.has(sigInfo.signature)) continue;
        this.processedSignatures.add(sigInfo.signature);

        // Cleanup old signatures (keep last 1000)
        if (this.processedSignatures.size > 1000) {
          const firstValue = this.processedSignatures.values().next().value;
          if (firstValue) this.processedSignatures.delete(firstValue);
        }

        // Get full transaction
        const tx = await this.connection.getParsedTransaction(sigInfo.signature, {
          maxSupportedTransactionVersion: 0,
        });

        if (!tx) continue;

        const whaleTransaction = await this.parseTransaction(tx, sigInfo.signature, walletAddress);
        if (whaleTransaction) {
          await this.processWhaleTransaction(whaleTransaction);
        }
      }
    } catch (error) {
      console.error(`Error polling Solana wallet ${walletAddress}:`, error);
    }
  }

  /**
   * Start monitoring Solana whale wallets
   */
  async startMonitoring(): Promise<void> {
    if (this.trackedWallets.size === 0) {
      console.log('ℹ️  No Solana whale wallets configured. Skipping Solana monitoring.');
      return;
    }

    console.log('🚀 Starting Solana whale wallet monitoring...');
    console.log(`📊 Threshold: $${config.whaleThresholdUSD.toLocaleString()}`);
    console.log(`👀 Watching ${this.trackedWallets.size} Solana wallet(s):`);
    this.trackedWallets.forEach(wallet => console.log(`   - ${wallet}`));
    console.log('');

    // Initialize last signatures for each wallet
    for (const wallet of this.trackedWallets) {
      try {
        const pubkey = new PublicKey(wallet);
        const sigs = await this.connection.getSignaturesForAddress(pubkey, { limit: 1 });
        if (sigs.length > 0) {
          this.lastSignatures.set(wallet, sigs[0].signature);
        }
      } catch (error) {
        console.error(`Failed to initialize wallet ${wallet}:`, error);
      }
    }

    // Poll every 5 seconds for new transactions
    this.pollingInterval = setInterval(async () => {
      for (const wallet of this.trackedWallets) {
        await this.pollWallet(wallet);
      }
    }, 5000);

    console.log('✅ Solana monitoring started! Polling every 5 seconds...\n');
  }

  /**
   * Stop monitoring
   */
  stopMonitoring(): void {
    if (this.pollingInterval) {
      clearInterval(this.pollingInterval);
      this.pollingInterval = null;
      console.log('🛑 Solana monitoring stopped.');
    }
  }

  /**
   * Add a new wallet to track
   */
  addWallet(address: string): void {
    this.trackedWallets.add(address);
    console.log(`➕ Added Solana wallet: ${address}`);
  }

  /**
   * Remove a wallet from tracking
   */
  removeWallet(address: string): void {
    this.trackedWallets.delete(address);
    this.lastSignatures.delete(address);
    console.log(`➖ Removed Solana wallet: ${address}`);
  }

  /**
   * Get list of tracked wallets
   */
  getTrackedWallets(): string[] {
    return Array.from(this.trackedWallets);
  }
}

export const solanaBlockchainService = new SolanaBlockchainService();
