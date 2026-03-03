import mongoose from 'mongoose';
import logger from '../../shared/utils/logger';
import { DatabaseConnectionError } from '../../shared/errors';

let isConnected = false;
let listenersAttached = false;

export interface DatabaseConfig {
    uri: string;
    dbName?: string;
    maxPoolSize?: number;
    serverSelectionTimeoutMS?: number;
    socketTimeoutMS?: number;
}

/**
 * Connect to MongoDB with retry logic
 */
export async function connectDatabase(config: DatabaseConfig): Promise<void> {
    if (isConnected) {
        logger.debug('Already connected to MongoDB');
        return;
    }

    try {
        logger.info('Connecting to MongoDB...');

        await mongoose.connect(config.uri, {
            maxPoolSize: config.maxPoolSize ?? 10,
            serverSelectionTimeoutMS: config.serverSelectionTimeoutMS ?? 5000,
            socketTimeoutMS: config.socketTimeoutMS ?? 45000,
            dbName: config.dbName ?? 'what-whales-do',
        });

        isConnected = true;
        logger.info('✅ Connected to MongoDB successfully');

        // Handle connection events (only attach once)
        if (!listenersAttached) {
            listenersAttached = true;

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
        }
    } catch (error) {
        logger.error('Failed to connect to MongoDB:', error);
        throw new DatabaseConnectionError(
            `Failed to connect to MongoDB: ${error instanceof Error ? error.message : 'Unknown error'}`
        );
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
