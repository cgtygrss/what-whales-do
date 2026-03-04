/**
 * Event Bus Port
 * Defines the contract for the domain event system.
 */

export interface IDomainEvent {
    readonly eventType: string;
    readonly occurredAt: Date;
    readonly payload: unknown;
}

export type EventHandler<T extends IDomainEvent = IDomainEvent> = (event: T) => void | Promise<void>;

export interface IEventBus {
    publish<T extends IDomainEvent>(event: T): void | Promise<void>;
    subscribe<T extends IDomainEvent>(
        eventType: string,
        handler: EventHandler<T>
    ): void;
    unsubscribe(eventType: string, handler: EventHandler<IDomainEvent>): void;
}

/**
 * Generic use-case interface
 */
export interface IUseCase<TInput, TOutput> {
    execute(input: TInput): Promise<TOutput>;
}
