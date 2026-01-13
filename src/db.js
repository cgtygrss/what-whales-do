import mongoose, { Schema, Document } from 'mongoose';
import dotenv from 'dotenv';
dotenv.config();
const WhaleTransactionSchema = new Schema({
    signature: { type: String, required: true, unique: true },
    slot: { type: Number, required: true },
    timestamp: { type: Number, required: true },
    type: { type: String, required: true },
    amount: { type: Number, required: true },
    token: { type: String, required: true },
    sender: { type: String, required: true },
    receiver: { type: String, required: true },
    description: { type: String },
    postedToTwitter: { type: Boolean, default: false },
});
export const WhaleTransaction = mongoose.model('WhaleTransaction', WhaleTransactionSchema);
export const connectDB = async () => {
    try {
        const mongoURI = process.env.MONGO_URI || 'mongodb://localhost:27017/whales_db';
        await mongoose.connect(mongoURI);
        console.log('MongoDB Connected');
    }
    catch (error) {
        console.error('MongoDB Connection Error:', error);
        process.exit(1);
    }
};
//# sourceMappingURL=db.js.map