/**
 * Domain Events
 * Events represent things that have happened in the domain.
 * All event payloads are immutable snapshots.
 */

import { IDomainEvent } from '../ports/event-bus';
import { ParsedTransactionDTO, WhaleEntity, AlertType } from '../../shared/types';

// ============================================
// Base Event
// ============================================

abstract class DomainEvent implements IDomainEvent {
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
