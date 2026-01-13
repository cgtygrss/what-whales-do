import { connectDB } from './db.js';
import { fetchAndProcessTransactions } from './services/helius.js';
import { postWhaleAlerts } from './services/twitter.js';
import dotenv from 'dotenv';
dotenv.config();
const main = async () => {
    console.log("Starting Whale Watcher Bot...");
    await connectDB();
    // Loop
    setInterval(async () => {
        console.log("Running cycle...");
        await fetchAndProcessTransactions();
        await postWhaleAlerts();
        console.log("Cycle complete.");
    }, 60 * 1000); // Run every minute
};
main().catch(err => console.error("Fatal Error:", err));
//# sourceMappingURL=index.js.map