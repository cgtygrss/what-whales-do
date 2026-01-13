import mongoose from 'mongoose';
import { getConfig } from '../config';
import logger from '../utils/logger';

let isConnected = false;

/**
 * Connect to MongoDB with retry logic
 */
export async function connectDatabase(): Promise<void> {
    if (isConnected) {
        logger.debug('Already connected to MongoDB');
        return;
    }

    const config = getConfig();

    try {
        logger.info('Connecting to MongoDB...');

        await mongoose.connect(config.mongoUri, {
            maxPoolSize: 10,
            serverSelectionTimeoutMS: 5000,
            socketTimeoutMS: 45000,
            dbName: 'what-whales-do',
        });

        isConnected = true;
        logger.info('✅ Connected to MongoDB successfully');

        // Handle connection events
        mongoose.connection.on('error', (error) => {
            logger.error('MongoDB connection error:', error);
            isConnected = false;
        });

        mongoose.connection.on('disconnected', () => {
            logger.warn('MongoDB disconnected');
            isConnected = false;
        });

        mongoose.connection.on('reconnected', () => {
            logger.info('MongoDB reconnected');
            isConnected = true;
        });

    } catch (error) {
        logger.error('Failed to connect to MongoDB:', error);
        throw error;
    }
}

/**
 * Disconnect from MongoDB gracefully
 */
export async function disconnectDatabase(): Promise<void> {
    if (!isConnected) {
        return;
    }

    try {
        await mongoose.disconnect();
        isConnected = false;
        logger.info('Disconnected from MongoDB');
    } catch (error) {
        logger.error('Error disconnecting from MongoDB:', error);
        throw error;
    }
}

/**
 * Check if database is connected
 */
export function isDatabaseConnected(): boolean {
    return isConnected && mongoose.connection.readyState === 1;
}

/**
 * Get the mongoose connection
 */
export function getConnection(): mongoose.Connection {
    return mongoose.connection;
}

export default {
    connect: connectDatabase,
    disconnect: disconnectDatabase,
    isConnected: isDatabaseConnected,
    getConnection,
};
