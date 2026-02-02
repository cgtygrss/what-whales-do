/**
 * Whale Domain Entity
 * Represents a whale wallet with business logic
 */

import { WhaleEntity } from '../../shared/types';

export class Whale implements WhaleEntity {
    public id?: string;
    public address: string;
    public firstSeen: Date;
    public lastActivity: Date;
    public totalVolumeSol: number;
    public totalVolumeUsd: number;
    public transactionCount: number;
    public largestTransactionSol: number;
    public balanceSol: number;
    public balanceUsd: number;
    public tags: string[];
    public score: number;
    public isTracked: boolean;
    public notes?: string;

    constructor(data: WhaleEntity) {
        this.id = data.id;
        this.address = data.address;
        this.firstSeen = data.firstSeen;
        this.lastActivity = data.lastActivity;
        this.totalVolumeSol = data.totalVolumeSol;
        this.totalVolumeUsd = data.totalVolumeUsd;
        this.transactionCount = data.transactionCount;
        this.largestTransactionSol = data.largestTransactionSol;
        this.balanceSol = data.balanceSol;
        this.balanceUsd = data.balanceUsd;
        this.tags = data.tags;
        this.score = data.score;
        this.isTracked = data.isTracked;
        this.notes = data.notes;
    }

    /**
     * Create a new whale from first transaction
     */
    static createFromTransaction(
        address: string,
        amountSol: number,
        amountUsd: number,
        balanceSol?: number,
        balanceUsd?: number
    ): Whale {
        const now = new Date();
        return new Whale({
            address,
            firstSeen: now,
            lastActivity: now,
            totalVolumeSol: amountSol,
            totalVolumeUsd: amountUsd,
            transactionCount: 1,
            largestTransactionSol: amountSol,
            balanceSol: balanceSol ?? 0,
            balanceUsd: balanceUsd ?? 0,
            tags: [],
            score: 100, // Initial whale score
            isTracked: true,
        });
    }

    /**
     * Record a new transaction
     */
    recordTransaction(amountSol: number, amountUsd: number): void {
        this.lastActivity = new Date();
        this.totalVolumeSol += amountSol;
        this.totalVolumeUsd += amountUsd;
        this.transactionCount += 1;

        if (amountSol > this.largestTransactionSol) {
            this.largestTransactionSol = amountSol;
        }

        this.recalculateScore();
    }

    /**
     * Update balance information
     */
    updateBalance(balanceSol: number, balanceUsd: number): void {
        this.balanceSol = balanceSol;
        this.balanceUsd = balanceUsd;
        this.recalculateScore();
    }

    /**
     * Calculate whale score based on activity and balance
     */
    private recalculateScore(): void {
        let score = 0;

        // Volume score (0-30 points)
        if (this.totalVolumeUsd >= 10_000_000) score += 30;
        else if (this.totalVolumeUsd >= 1_000_000) score += 25;
        else if (this.totalVolumeUsd >= 100_000) score += 20;
        else if (this.totalVolumeUsd >= 10_000) score += 15;
        else score += 10;

        // Balance score (0-30 points)
        if (this.balanceUsd >= 10_000_000) score += 30;
        else if (this.balanceUsd >= 1_000_000) score += 25;
        else if (this.balanceUsd >= 100_000) score += 20;
        else if (this.balanceUsd >= 10_000) score += 15;
        else score += 5;

        // Activity score (0-20 points)
        const daysSinceLastActivity =
            (Date.now() - this.lastActivity.getTime()) / (1000 * 60 * 60 * 24);
        if (daysSinceLastActivity < 1) score += 20;
        else if (daysSinceLastActivity < 7) score += 15;
        else if (daysSinceLastActivity < 30) score += 10;
        else score += 5;

        // Transaction frequency score (0-20 points)
        if (this.transactionCount >= 100) score += 20;
        else if (this.transactionCount >= 50) score += 15;
        else if (this.transactionCount >= 10) score += 10;
        else score += 5;

        this.score = Math.min(score, 100);
    }

    /**
     * Get activity rating
     */
    getActivityRating(): 'very_active' | 'active' | 'moderate' | 'inactive' {
        const daysSinceLastActivity =
            (Date.now() - this.lastActivity.getTime()) / (1000 * 60 * 60 * 24);
        
        if (daysSinceLastActivity < 1) return 'very_active';
        if (daysSinceLastActivity < 7) return 'active';
        if (daysSinceLastActivity < 30) return 'moderate';
        return 'inactive';
    }

    /**
     * Add a tag
     */
    addTag(tag: string): void {
        if (!this.tags.includes(tag)) {
            this.tags.push(tag);
        }
    }

    /**
     * Remove a tag
     */
    removeTag(tag: string): void {
        this.tags = this.tags.filter(t => t !== tag);
    }

    /**
     * Check if whale has a specific tag
     */
    hasTag(tag: string): boolean {
        return this.tags.includes(tag);
    }

    /**
     * Toggle tracking status
     */
    setTracked(tracked: boolean): void {
        this.isTracked = tracked;
    }

    /**
     * Get average transaction size
     */
    getAverageTransactionSol(): number {
        return this.transactionCount > 0
            ? this.totalVolumeSol / this.transactionCount
            : 0;
    }

    /**
     * Convert to plain object
     */
    toEntity(): WhaleEntity {
        return {
            id: this.id,
            address: this.address,
            firstSeen: this.firstSeen,
            lastActivity: this.lastActivity,
            totalVolumeSol: this.totalVolumeSol,
            totalVolumeUsd: this.totalVolumeUsd,
            transactionCount: this.transactionCount,
            largestTransactionSol: this.largestTransactionSol,
            balanceSol: this.balanceSol,
            balanceUsd: this.balanceUsd,
            tags: this.tags,
            score: this.score,
            isTracked: this.isTracked,
            notes: this.notes,
        };
    }
}
