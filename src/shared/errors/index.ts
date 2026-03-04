/**
 * Custom error classes for the application
 * Following the Result pattern for better error handling
 */

export class AppError extends Error {
    public readonly code: string;
    public readonly statusCode: number;
    public readonly isOperational: boolean;
    public readonly context?: Record<string, unknown>;

    constructor(
        message: string,
        code: string,
        statusCode: number = 500,
        isOperational: boolean = true,
        context?: Record<string, unknown>
    ) {
        super(message);
        this.code = code;
        this.statusCode = statusCode;
        this.isOperational = isOperational;
        this.context = context;

        Object.setPrototypeOf(this, new.target.prototype);
        Error.captureStackTrace(this, this.constructor);
    }
}

// ============================================
// Infrastructure Errors
// ============================================

export class DatabaseConnectionError extends AppError {
    constructor(message: string = 'Failed to connect to database') {
        super(message, 'DATABASE_CONNECTION_ERROR', 503, true);
    }
}

export class HeliusApiError extends AppError {
    constructor(message: string, context?: Record<string, unknown>) {
        super(message, 'HELIUS_API_ERROR', 502, true, context);
    }
}

export class TwitterApiError extends AppError {
    constructor(message: string, context?: Record<string, unknown>) {
        super(message, 'TWITTER_API_ERROR', 502, true, context);
    }
}

export class TelegramApiError extends AppError {
    constructor(message: string, context?: Record<string, unknown>) {
        super(message, 'TELEGRAM_API_ERROR', 502, true, context);
    }
}

export class ConfigurationError extends AppError {
    constructor(message: string) {
        super(message, 'CONFIGURATION_ERROR', 500, false);
    }
}
