/**
 * Domain Events
 * Events represent things that have happened in the domain
 */

import { IDomainEvent } from '../interfaces';
import { ParsedTransactionDTO, WhaleEntity, AlertType } from '../../shared/types';

// ============================================
// Base Event Class
// ============================================

export abstract class DomainEvent implements IDomainEvent {
    public readonly occurredAt: Date;
    public abstract readonly eventType: string;
    public abstract readonly payload: unknown;

    constructor() {
        this.occurredAt = new Date();
    }
}

// ============================================
// Transaction Events
// ============================================

export class TransactionReceivedEvent extends DomainEvent {
    public readonly eventType = 'transaction.received';
    
    constructor(public readonly payload: { transactions: ParsedTransactionDTO[] }) {
        super();
    }
}

export class TransactionProcessedEvent extends DomainEvent {
    public readonly eventType = 'transaction.processed';
    
    constructor(public readonly payload: { 
        transaction: ParsedTransactionDTO;
        isWhale: boolean;
        alertType?: AlertType;
    }) {
        super();
    }
}

export class HighValueTransactionEvent extends DomainEvent {
    public readonly eventType = 'transaction.high_value';
    
    constructor(public readonly payload: { transaction: ParsedTransactionDTO }) {
        super();
    }
}

// ============================================
// Whale Events
// ============================================

export class WhaleDetectedEvent extends DomainEvent {
    public readonly eventType = 'whale.detected';
    
    constructor(public readonly payload: { 
        transaction: ParsedTransactionDTO;
        walletAddress: string;
        isNewWhale: boolean;
    }) {
        super();
    }
}

export class NewWhaleRegisteredEvent extends DomainEvent {
    public readonly eventType = 'whale.registered';
    
    constructor(public readonly payload: { whale: WhaleEntity }) {
        super();
    }
}

export class WhaleActivityEvent extends DomainEvent {
    public readonly eventType = 'whale.activity';
    
    constructor(public readonly payload: {
        whale: WhaleEntity;
        transaction: ParsedTransactionDTO;
    }) {
        super();
    }
}

// ============================================
// Alert Events
// ============================================

export class AlertTriggeredEvent extends DomainEvent {
    public readonly eventType = 'alert.triggered';
    
    constructor(public readonly payload: {
        transaction: ParsedTransactionDTO;
        alertType: AlertType;
    }) {
        super();
    }
}

export class TweetPostedEvent extends DomainEvent {
    public readonly eventType = 'alert.tweet_posted';
    
    constructor(public readonly payload: {
        tweetId: string;
        transactionSignature: string;
    }) {
        super();
    }
}

export class TelegramAlertSentEvent extends DomainEvent {
    public readonly eventType = 'alert.telegram_sent';
    
    constructor(public readonly payload: {
        messageId: string;
        transactionSignature: string;
        chatId: string;
    }) {
        super();
    }
}

// ============================================
// Bot Lifecycle Events
// ============================================

export class BotStartedEvent extends DomainEvent {
    public readonly eventType = 'bot.started';
    
    constructor(public readonly payload: { startedAt: Date }) {
        super();
    }
}

export class BotStoppedEvent extends DomainEvent {
    public readonly eventType = 'bot.stopped';
    
    constructor(public readonly payload: {
        stoppedAt: Date;
        stats: {
            transactionsProcessed: number;
            whalesDetected: number;
            tweetsPosted: number;
            errors: number;
        };
    }) {
        super();
    }
}

export class MonitoringStartedEvent extends DomainEvent {
    public readonly eventType = 'monitoring.started';
    
    constructor(public readonly payload: { programId: string }) {
        super();
    }
}

export class MonitoringStoppedEvent extends DomainEvent {
    public readonly eventType = 'monitoring.stopped';
    
    constructor(public readonly payload: Record<string, never>) {
        super();
    }
}

// ============================================
// Error Events
// ============================================

export class ErrorOccurredEvent extends DomainEvent {
    public readonly eventType = 'error.occurred';
    
    constructor(public readonly payload: {
        error: Error;
        context: string;
    }) {
        super();
    }
}
