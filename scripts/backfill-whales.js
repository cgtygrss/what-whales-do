require('dotenv').config();
const mongoose = require('mongoose');

function calculateWhaleScore(totalVolumeUsd, transactionCount, largestTransactionSol) {
    const volumeScore = Math.min(totalVolumeUsd / 100000, 50);
    const activityScore = Math.min(transactionCount * 2, 25);
    const sizeScore = Math.min(largestTransactionSol / 100, 25);
    return Math.round(volumeScore + activityScore + sizeScore);
}

async function main() {
    if (!process.env.MONGO_URI) {
        throw new Error('MONGO_URI is missing in environment variables');
    }

    await mongoose.connect(process.env.MONGO_URI, { dbName: 'what-whales-do' });
    const db = mongoose.connection.db;

    const whaleWallets = await db.collection('transactions').aggregate([
        { $match: { isWhaleTransaction: true } },
        {
            $group: {
                _id: '$walletAddress',
                firstSeen: { $min: '$timestamp' },
                lastActivity: { $max: '$timestamp' },
                totalVolumeSol: { $sum: '$amountSol' },
                totalVolumeUsd: { $sum: '$amountUsd' },
                transactionCount: { $sum: 1 },
                largestTransactionSol: { $max: '$amountSol' },
            },
        },
    ]).toArray();

    if (whaleWallets.length === 0) {
        console.log('No whale transactions found to backfill.');
        await mongoose.disconnect();
        return;
    }

    const operations = whaleWallets.map((wallet) => {
        const totalVolumeUsd = Number(wallet.totalVolumeUsd || 0);
        const transactionCount = Number(wallet.transactionCount || 0);
        const largestTransactionSol = Number(wallet.largestTransactionSol || 0);

        return {
            updateOne: {
                filter: { address: wallet._id },
                update: {
                    $set: {
                        address: wallet._id,
                        firstSeen: wallet.firstSeen,
                        lastActivity: wallet.lastActivity,
                        totalVolumeSol: Number(wallet.totalVolumeSol || 0),
                        totalVolumeUsd,
                        transactionCount,
                        largestTransactionSol,
                        balanceSol: 0,
                        balanceUsd: 0,
                        tags: ['auto-detected', 'backfilled'],
                        score: calculateWhaleScore(totalVolumeUsd, transactionCount, largestTransactionSol),
                        isTracked: true,
                        notes: '',
                    },
                },
                upsert: true,
            },
        };
    });

    const result = await db.collection('whales').bulkWrite(operations, { ordered: false });
    const whalesCollectionCount = await db.collection('whales').countDocuments();

    console.log(
        JSON.stringify(
            {
                sourceWhaleWallets: whaleWallets.length,
                upserted: result.upsertedCount,
                matched: result.matchedCount,
                modified: result.modifiedCount,
                whalesCollectionCount,
            },
            null,
            2
        )
    );

    await mongoose.disconnect();
}

main().catch((error) => {
    console.error('Backfill failed:', error);
    process.exit(1);
});