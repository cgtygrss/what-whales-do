/**
 * Event Bus Implementation
 * A simple in-memory event bus for publishing and subscribing to domain events
 */

import { IEventBus, IDomainEvent, EventHandler } from '../interfaces';
import logger from '../../shared/utils/logger';

export class EventBus implements IEventBus {
    private handlers: Map<string, Set<EventHandler<IDomainEvent>>> = new Map();
    private static instance: EventBus | null = null;

    private constructor() {
        logger.info('EventBus initialized');
    }

    /**
     * Get singleton instance
     */
    public static getInstance(): EventBus {
        if (!EventBus.instance) {
            EventBus.instance = new EventBus();
        }
        return EventBus.instance;
    }

    /**
     * Reset instance (useful for testing)
     */
    public static resetInstance(): void {
        if (EventBus.instance) {
            EventBus.instance.clearAllHandlers();
        }
        EventBus.instance = null;
    }

    /**
     * Publish an event to all subscribers.
     * Critical event handlers are awaited. Failures are logged.
     */
    public async publish<T extends IDomainEvent>(event: T): Promise<void> {
        const eventHandlers = this.handlers.get(event.eventType);
        
        if (!eventHandlers || eventHandlers.size === 0) {
            logger.debug(`No handlers for event: ${event.eventType}`);
            return;
        }

        logger.debug(`Publishing event: ${event.eventType} to ${eventHandlers.size} handlers`);

        // Execute handlers and await them so failures are caught
        const handlerPromises = Array.from(eventHandlers).map(async (handler) => {
            try {
                await handler(event);
            } catch (error) {
                logger.error(`Error handling event ${event.eventType}:`, error);
            }
        });

        await Promise.all(handlerPromises);
    }

    /**
     * Subscribe to an event type
     */
    public subscribe<T extends IDomainEvent>(
        eventType: string,
        handler: EventHandler<T>
    ): void {
        if (!this.handlers.has(eventType)) {
            this.handlers.set(eventType, new Set());
        }

        this.handlers.get(eventType)!.add(handler as EventHandler<IDomainEvent>);
        logger.debug(`Subscribed handler to event: ${eventType}`);
    }

    /**
     * Unsubscribe from an event type
     */
    public unsubscribe(eventType: string, handler: EventHandler<IDomainEvent>): void {
        const eventHandlers = this.handlers.get(eventType);
        
        if (eventHandlers) {
            eventHandlers.delete(handler);
            logger.debug(`Unsubscribed handler from event: ${eventType}`);
        }
    }

    /**
     * Clear all handlers for an event type
     */
    public clearHandlers(eventType: string): void {
        this.handlers.delete(eventType);
        logger.debug(`Cleared all handlers for event: ${eventType}`);
    }

    /**
     * Clear all handlers
     */
    public clearAllHandlers(): void {
        this.handlers.clear();
        logger.debug('Cleared all event handlers');
    }

    /**
     * Get handler count for an event type
     */
    public getHandlerCount(eventType: string): number {
        return this.handlers.get(eventType)?.size ?? 0;
    }
}

// Export singleton instance
export const eventBus = EventBus.getInstance();
