/**
 * Subscription Repository Implementation
 */

import { ISubscriptionRepository } from '../../../core/interfaces';
import {
    AlertPreferences,
    AlertType,
    SubscriptionEntity,
    TransactionType,
} from '../../../shared/types';
import { SubscriptionModel, SubscriptionDocument } from '../models/subscription.model';
import logger from '../../../shared/utils/logger';

const DAY_MS = 24 * 60 * 60 * 1000;

const DEFAULT_ALERT_PREFERENCES: AlertPreferences = {
    minAlertUsd: 5000,
    minConfidenceScore: 60,
    allowedAlertTypes: ['WHALE', 'HIGH_VALUE'],
    allowedTransactionTypes: ['BUY', 'SELL', 'SWAP'],
};

const ALLOWED_ALERT_TYPES: AlertType[] = ['WHALE', 'HIGH_VALUE'];
const ALLOWED_TRANSACTION_TYPES: TransactionType[] = ['BUY', 'SELL', 'SWAP'];

export class MongoSubscriptionRepository implements ISubscriptionRepository {
    constructor(private readonly defaultTrialDays: number = 7) {}

    private normalizeAlertPreferences(
        current?: Partial<AlertPreferences>,
        updates?: Partial<AlertPreferences>
    ): AlertPreferences {
        const merged: AlertPreferences = {
            ...DEFAULT_ALERT_PREFERENCES,
            ...current,
            ...updates,
        };

        const normalizedAlertTypes = (merged.allowedAlertTypes ?? DEFAULT_ALERT_PREFERENCES.allowedAlertTypes)
            .filter((type): type is AlertType => ALLOWED_ALERT_TYPES.includes(type));

        const normalizedTxTypes = (merged.allowedTransactionTypes ?? DEFAULT_ALERT_PREFERENCES.allowedTransactionTypes)
            .filter((type): type is TransactionType => ALLOWED_TRANSACTION_TYPES.includes(type));

        return {
            minAlertUsd: Math.max(0, merged.minAlertUsd ?? DEFAULT_ALERT_PREFERENCES.minAlertUsd),
            minConfidenceScore: Math.min(100, Math.max(0, merged.minConfidenceScore ?? DEFAULT_ALERT_PREFERENCES.minConfidenceScore)),
            allowedAlertTypes: normalizedAlertTypes.length > 0
                ? normalizedAlertTypes
                : DEFAULT_ALERT_PREFERENCES.allowedAlertTypes,
            allowedTransactionTypes: normalizedTxTypes.length > 0
                ? normalizedTxTypes
                : DEFAULT_ALERT_PREFERENCES.allowedTransactionTypes,
        };
    }

    private toEntity(doc: SubscriptionDocument): SubscriptionEntity {
        return {
            id: doc._id?.toString(),
            chatId: doc.chatId,
            isActive: doc.isActive,
            plan: doc.plan,
            isPaid: doc.isPaid,
            subscribedAt: doc.subscribedAt,
            unsubscribedAt: doc.unsubscribedAt,
            trialEndsAt: doc.trialEndsAt,
            paidUntil: doc.paidUntil,
            lastPaymentAt: doc.lastPaymentAt,
            alertPreferences: this.normalizeAlertPreferences(doc.alertPreferences as Partial<AlertPreferences> | undefined),
        };
    }

    async findByChatId(chatId: string): Promise<SubscriptionEntity | null> {
        const doc = await SubscriptionModel.findOne({ chatId });
        return doc ? this.toEntity(doc) : null;
    }

    async findAllActive(): Promise<SubscriptionEntity[]> {
        const docs = await SubscriptionModel.find({ isActive: true });
        return docs.map(doc => this.toEntity(doc));
    }

    async subscribe(chatId: string, options?: { trialDays?: number }): Promise<SubscriptionEntity> {
        const trialDays = Math.max(0, options?.trialDays ?? this.defaultTrialDays);
        const now = new Date();
        const existing = await SubscriptionModel.findOne({ chatId });

        if (existing) {
            existing.isActive = true;
            existing.unsubscribedAt = undefined;
            existing.plan = 'STANDARD';
            if (!existing.alertPreferences) {
                existing.alertPreferences = this.normalizeAlertPreferences();
            } else {
                existing.alertPreferences = this.normalizeAlertPreferences(
                    existing.alertPreferences as Partial<AlertPreferences>
                );
            }

            const hasPaidAccess =
                existing.isPaid
                && !!existing.paidUntil
                && existing.paidUntil.getTime() > now.getTime();

            const hasTrialAccess =
                !!existing.trialEndsAt
                && existing.trialEndsAt.getTime() > now.getTime();

            if (!hasPaidAccess && !hasTrialAccess && !existing.trialEndsAt && trialDays > 0) {
                existing.trialEndsAt = new Date(now.getTime() + trialDays * DAY_MS);
            }

            await existing.save();
            logger.info(`Chat ${chatId} resubscribed`);
            return this.toEntity(existing);
        }

        const doc = new SubscriptionModel({
            chatId,
            isActive: true,
            plan: 'STANDARD',
            isPaid: false,
            subscribedAt: new Date(),
            trialEndsAt: trialDays > 0
                ? new Date(now.getTime() + trialDays * DAY_MS)
                : undefined,
            alertPreferences: this.normalizeAlertPreferences(),
        });

        await doc.save();
        logger.info(`Chat ${chatId} subscribed`);
        return this.toEntity(doc);
    }

    async unsubscribe(chatId: string): Promise<boolean> {
        const result = await SubscriptionModel.findOneAndUpdate(
            { chatId },
            { isActive: false, unsubscribedAt: new Date() }
        );
        
        if (result) {
            logger.info(`Chat ${chatId} unsubscribed`);
            return true;
        }
        return false;
    }

    async isSubscribed(chatId: string): Promise<boolean> {
        const count = await SubscriptionModel.countDocuments({
            chatId,
            isActive: true,
        });
        return count > 0;
    }

    async activatePaidSubscription(
        chatId: string,
        periodDays: number
    ): Promise<SubscriptionEntity | null> {
        const normalizedPeriodDays = Math.max(1, Math.floor(periodDays));
        const now = new Date();

        let doc = await SubscriptionModel.findOne({ chatId });

        if (!doc) {
            doc = new SubscriptionModel({
                chatId,
                isActive: true,
                plan: 'STANDARD',
                isPaid: true,
                subscribedAt: now,
                lastPaymentAt: now,
                trialEndsAt: undefined,
                paidUntil: new Date(now.getTime() + normalizedPeriodDays * DAY_MS),
                alertPreferences: this.normalizeAlertPreferences(),
            });

            await doc.save();
            logger.info(`Chat ${chatId} subscribed and activated for ${normalizedPeriodDays} day(s)`);
            return this.toEntity(doc);
        }

        const currentPaidUntil = doc.paidUntil instanceof Date
            ? doc.paidUntil
            : undefined;
        const base = currentPaidUntil && currentPaidUntil > now
            ? currentPaidUntil
            : now;

        doc.isActive = true;
        doc.unsubscribedAt = undefined;
        doc.plan = 'STANDARD';
        doc.isPaid = true;
        doc.lastPaymentAt = now;
        doc.paidUntil = new Date(base.getTime() + normalizedPeriodDays * DAY_MS);
        if (!doc.alertPreferences) {
            doc.alertPreferences = this.normalizeAlertPreferences();
        }

        await doc.save();
        logger.info(`Chat ${chatId} payment activated until ${doc.paidUntil.toISOString()}`);
        return this.toEntity(doc);
    }

    async updateAlertPreferences(
        chatId: string,
        preferences: Partial<AlertPreferences>
    ): Promise<SubscriptionEntity | null> {
        const doc = await SubscriptionModel.findOne({ chatId });
        if (!doc) {
            return null;
        }

        doc.alertPreferences = this.normalizeAlertPreferences(
            doc.alertPreferences as Partial<AlertPreferences> | undefined,
            preferences
        );

        await doc.save();
        logger.info(`Alert preferences updated for chat ${chatId}`);
        return this.toEntity(doc);
    }
}
