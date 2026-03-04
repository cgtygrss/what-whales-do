/**
 * In-Memory Event Bus Implementation
 *
 * Infrastructure adapter that implements the IEventBus port.
 * Moved from core/events — the domain defines the port, infra owns the impl.
 */

import { IEventBus, IDomainEvent, EventHandler } from '../../domain/ports/event-bus';
import logger from '../../shared/utils/logger';

export class EventBus implements IEventBus {
    private handlers = new Map<string, Set<EventHandler<IDomainEvent>>>();
    private static instance: EventBus | null = null;

    private constructor() {
        logger.info('EventBus initialized');
    }

    static getInstance(): EventBus {
        if (!EventBus.instance) EventBus.instance = new EventBus();
        return EventBus.instance;
    }

    static resetInstance(): void {
        if (EventBus.instance) EventBus.instance.clearAllHandlers();
        EventBus.instance = null;
    }

    async publish<T extends IDomainEvent>(event: T): Promise<void> {
        const set = this.handlers.get(event.eventType);
        if (!set || set.size === 0) {
            logger.debug(`No handlers for event: ${event.eventType}`);
            return;
        }

        logger.debug(`Publishing event: ${event.eventType} to ${set.size} handlers`);
        await Promise.all(
            Array.from(set).map(async (handler) => {
                try { await handler(event); }
                catch (error) { logger.error(`Error handling event ${event.eventType}:`, error); }
            }),
        );
    }

    subscribe<T extends IDomainEvent>(eventType: string, handler: EventHandler<T>): void {
        if (!this.handlers.has(eventType)) this.handlers.set(eventType, new Set());
        this.handlers.get(eventType)!.add(handler as EventHandler<IDomainEvent>);
        logger.debug(`Subscribed handler to event: ${eventType}`);
    }

    unsubscribe(eventType: string, handler: EventHandler<IDomainEvent>): void {
        this.handlers.get(eventType)?.delete(handler);
        logger.debug(`Unsubscribed handler from event: ${eventType}`);
    }

    clearHandlers(eventType: string): void {
        this.handlers.delete(eventType);
    }

    clearAllHandlers(): void {
        this.handlers.clear();
    }

    getHandlerCount(eventType: string): number {
        return this.handlers.get(eventType)?.size ?? 0;
    }
}
