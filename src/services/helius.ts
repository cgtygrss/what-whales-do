import { createHelius } from 'helius-sdk';
// import { type EnhancedTransaction } from 'helius-sdk'; 

// Minimal interface to satisfy TS
interface EnhancedTransaction {
    signature: string;
    type: string;
    tokenTransfers: any[];
    nativeTransfers: any[];
    events: any;
    slot?: number;
    timestamp?: number;
    feePayer: string;
    description?: string;
}
import dotenv from 'dotenv';
import { WhaleTransaction } from '../db.js';
import { PublicKey } from '@solana/web3.js';

dotenv.config();

const HELIUS_API_KEY = process.env.HELIUS_API_KEY;
const WHALE_THRESHOLD_USD = 100000; // Define whale threshold, e.g., $100k

if (!HELIUS_API_KEY) {
    console.error("HELIUS_API_KEY is not set in .env");
}

const helius = createHelius({ apiKey: HELIUS_API_KEY || '' });

export const fetchAndProcessTransactions = async () => {
    try {
        console.log("Fetching transactions...");

        // Jupiter V6 Program ID
        const JUPITER_PROGRAM_ID = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';

        // helius.rpc is the RpcClient
        const signatures = await helius.rpc.getSignaturesForAddress(
            new PublicKey(JUPITER_PROGRAM_ID),
            { limit: 20 }
        );

        const signatureList = signatures.map((s: { signature: string }) => s.signature);

        if (signatureList.length === 0) return;

        // Use parseTransactions (enhanced transactions)
        const transactions = await helius.rpc.getEnhancedTransactions({
            transactions: signatureList,
            commitment: 'finalized'
        });

        for (const tx of transactions) {
            if (tx.type === 'SWAP') {
                await processSwap(tx);
            }
        }

    } catch (error) {
        console.error("Error fetching transactions:", error);
    }
};

const processSwap = async (tx: EnhancedTransaction) => {
    const tokenTransfers = tx.tokenTransfers || [];
    const nativeTransfers = tx.nativeTransfers || [];
    const events = tx.events || {};
    const swapEvent = events['swap'] as any;

    // Logic: Look for large transfers
    // Simplified: Check any token transfer matching USDC greater than threshold
    // OR native transfer > threshold (approx)

    const usdcMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

    let estimatedValue = 0;
    let tokenSymbol = 'UNKNOWN';

    const stableTransfer = tokenTransfers.find(t => t.mint === usdcMint);
    if (stableTransfer) {
        estimatedValue = Number(stableTransfer.tokenAmount);
        tokenSymbol = 'USDC';
    } else {
        // Check SOL
        // Approximate SOL price to $150
        const solTransfer = nativeTransfers.find(t => t.fromUserAccount === tx.feePayer || t.toUserAccount === tx.feePayer);
        if (solTransfer) {
            const solAmount = solTransfer.amount / 1e9;
            estimatedValue = solAmount * 150;
            tokenSymbol = 'SOL';
        }
    }

    if (estimatedValue >= WHALE_THRESHOLD_USD) {
        console.log(`Whale detected! $${estimatedValue.toFixed(2)}`);

        try {
            await WhaleTransaction.create({
                signature: tx.signature,
                slot: tx.slot || 0,
                timestamp: tx.timestamp || Date.now() / 1000,
                type: tx.type || 'UNKNOWN',
                amount: estimatedValue,
                token: tokenSymbol,
                sender: tx.feePayer || 'UNKNOWN',
                receiver: 'DEX',
                description: tx.description || 'Big Swap Detected',
                postedToTwitter: false
            });
            console.log("Saved to DB");
        } catch (err: any) {
            if (err.code === 11000) {
                // Duplicate
            } else {
                console.error("DB Error", err);
            }
        }
    }
};
