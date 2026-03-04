/**
 * Subscription Access Domain Service
 *
 * Single source of truth for plan access checks and alert preference logic.
 * Previously duplicated across ApplicationService, TelegramService,
 * and TelegramCommandHandler.
 */

import {
    AlertPreferences,
    ParsedTransactionDTO,
    SubscriptionEntity,
    TradingSignalDTO,
} from '../../shared/types';

export const DEFAULT_ALERT_PREFERENCES: AlertPreferences = {
    minAlertUsd: 5000,
    minConfidenceScore: 60,
    allowedAlertTypes: ['WHALE', 'HIGH_VALUE'],
    allowedTransactionTypes: ['BUY', 'SELL', 'SWAP'],
};

/**
 * Check whether a subscription currently has alert access
 * (either paid or in trial period).
 */
export function hasAlertAccess(
    subscription: SubscriptionEntity | null | undefined,
    at: Date = new Date(),
): boolean {
    if (!subscription || !subscription.isActive) {
        return false;
    }

    const now = at.getTime();

    const isPaidActive =
        subscription.isPaid
        && !!subscription.paidUntil
        && subscription.paidUntil.getTime() > now;

    const isTrialActive =
        !!subscription.trialEndsAt
        && subscription.trialEndsAt.getTime() > now;

    return isPaidActive || isTrialActive;
}

/**
 * Return alert preferences merged with defaults.
 */
export function getEffectivePreferences(
    subscription: SubscriptionEntity | null | undefined,
): AlertPreferences {
    return {
        ...DEFAULT_ALERT_PREFERENCES,
        ...(subscription?.alertPreferences ?? {}),
    };
}

/**
 * Determine whether a specific transaction should be delivered
 * to the given subscriber, considering plan access and
 * alert preferences.
 */
export function shouldReceiveAlert(
    subscription: SubscriptionEntity,
    tx: ParsedTransactionDTO,
): boolean {
    if (!hasAlertAccess(subscription)) {
        return false;
    }

    const prefs = getEffectivePreferences(subscription);

    if (tx.amountUsd < prefs.minAlertUsd) {
        return false;
    }

    if (!prefs.allowedTransactionTypes.includes(tx.type)) {
        return false;
    }

    if (tx.alertType && !prefs.allowedAlertTypes.includes(tx.alertType)) {
        return false;
    }

    const confidence = tx.alertMetadata?.confidenceScore ?? 0;
    if (confidence < prefs.minConfidenceScore) {
        return false;
    }

    return true;
}

/**
 * Determine whether a directional signal should be delivered
 * to the given subscriber.
 */
export function shouldReceiveSignal(
    subscription: SubscriptionEntity,
    signal: TradingSignalDTO,
): boolean {
    if (!hasAlertAccess(subscription)) {
        return false;
    }

    const prefs = getEffectivePreferences(subscription);
    const totalDirectionalFlow = signal.buyFlowUsd + signal.sellFlowUsd;

    if (signal.confidenceScore < prefs.minConfidenceScore) {
        return false;
    }

    if (totalDirectionalFlow < prefs.minAlertUsd) {
        return false;
    }

    return true;
}
