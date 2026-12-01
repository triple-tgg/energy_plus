import dotenv from 'dotenv';

dotenv.config();

const parseBoolean = (value: string | undefined, fallback: boolean): boolean => {
    if (value === undefined) {
        return fallback;
    }
    return ['true', '1', 'yes', 'on'].includes(value.toLowerCase());
};

const parseNumber = (value: string | undefined, fallback: number): number => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const aggregationConfig = {
    enabled: parseBoolean(process.env.AGGREGATION_ENABLED, true),
    // The 15-minute meter snapshots refresh during the current interval.
    // Keep this separate from daily/monthly jobs and raw-data retention.
    realtimeEnabled: parseBoolean(process.env.AGGREGATION_REALTIME_ENABLED, true),
    realtimeCron: process.env.AGGREGATION_REALTIME_CRON || '*/5 * * * *',
    dailyCron: process.env.AGGREGATION_DAILY_CRON || '0 0 * * *',
    monthlyCron: process.env.AGGREGATION_MONTHLY_CRON || '0 0 20 * *',
    // Run retention & timestamp compaction every hour at minute 30 (keeps Realtime <= 24h and compacts > 3 months)
    retentionCron: process.env.AGGREGATION_RETENTION_CRON || '30 * * * *',
    retentionMonths: parseNumber(process.env.AGGREGATION_RETENTION_MONTHS, 3),
    retentionHours: parseNumber(process.env.AGGREGATION_RETENTION_HOURS, 24),
    timezone: process.env.AGGREGATION_TIMEZONE || 'Asia/Bangkok',
    intervalMinutes: parseNumber(process.env.AGGREGATION_INTERVAL_MINUTES, 15),
    lookbackMinutes: parseNumber(process.env.AGGREGATION_LOOKBACK_MINUTES, 15),
    cleanupBatchSize: parseNumber(process.env.AGGREGATION_CLEANUP_BATCH_SIZE, 10000),
};
