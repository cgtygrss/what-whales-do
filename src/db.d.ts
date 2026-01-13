import mongoose, { Document } from 'mongoose';
export interface IWhaleTransaction extends Document {
    signature: string;
    slot: number;
    timestamp: number;
    type: string;
    amount: number;
    token: string;
    sender: string;
    receiver: string;
    description: string;
    postedToTwitter: boolean;
}
export declare const WhaleTransaction: mongoose.Model<IWhaleTransaction, {}, {}, {}, mongoose.Document<unknown, {}, IWhaleTransaction, {}, mongoose.DefaultSchemaOptions> & IWhaleTransaction & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
} & {
    id: string;
}, any, IWhaleTransaction>;
export declare const connectDB: () => Promise<void>;
//# sourceMappingURL=db.d.ts.map