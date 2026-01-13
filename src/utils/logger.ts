import winston from 'winston';
import { getConfig } from '../config';

const config = getConfig();

// Custom format for console output
const consoleFormat = winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.colorize(),
    winston.format.printf(({ timestamp, level, message, ...meta }) => {
        const metaStr = Object.keys(meta).length ? JSON.stringify(meta, null, 2) : '';
        return `[${timestamp}] ${level}: ${message} ${metaStr}`;
    })
);

// JSON format for file logging
const fileFormat = winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
);

// Create logger instance
export const logger = winston.createLogger({
    level: config.logLevel,
    defaultMeta: { service: 'whale-tracker' },
    transports: [
        // Console transport with colors
        new winston.transports.Console({
            format: consoleFormat,
        }),
        // File transport for errors
        new winston.transports.File({
            filename: 'logs/error.log',
            level: 'error',
            format: fileFormat,
        }),
        // File transport for all logs
        new winston.transports.File({
            filename: 'logs/combined.log',
            format: fileFormat,
        }),
    ],
});

// Create logs directory if it doesn't exist
import fs from 'fs';
import path from 'path';

const logsDir = path.join(process.cwd(), 'logs');
if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true });
}

export default logger;
