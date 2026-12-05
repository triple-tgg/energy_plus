import { query } from '../config/database';
import { AppError } from '../middleware/errorHandler';

/**
 * Billing cycle ("มิเตอร์ครบรอบ") helpers.
 *
 * - Cut-off day (วันตัดรอบ) is one global setting (billing_settings.cutoff_day, 1–31).
 *   NULL = calendar month (cut-off at the last day of the month).
 * - Reading at a cut-off day = the LAST valid reading (> 0) up to 24:00 of that day (Asia/Bangkok).
 *   When no reading exists on that day the latest earlier reading is used (look back until found).
 * - Consumption = reading(this cut-off) − reading(previous cut-off).
 *   If negative (meter rolled over / reset) and meter.max_kwh is set → max_kwh + diff.
 *   e.g. prev 9000, now 100, max 9999 → 100 − 9000 = −8900 → 9999 + (−8900) = 1099.
 */

export interface BillingSettings {
    cutoffDay: number | null;
    updatedBy?: string | null;
    updatedAt?: string | null;
}

let schemaReady: Promise<void> | null = null;
const ensureSchema = (): Promise<void> => {
    if (!schemaReady) {
        schemaReady = (async () => {
            await query(`
                CREATE TABLE IF NOT EXISTS billing_settings (
                    id          SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
                    cutoff_day  SMALLINT CHECK (cutoff_day BETWEEN 1 AND 31),
                    updated_by  VARCHAR(100),
                    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            `);
            await query(`INSERT INTO billing_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
        })().catch((err) => {
            schemaReady = null;
            throw err;
        });
    }
    return schemaReady;
};

let cache: { value: BillingSettings; at: number } | null = null;
const CACHE_MS = 30_000;

export const getBillingSettings = async (): Promise<BillingSettings> => {
    if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
    await ensureSchema();
    const { rows } = await query(`SELECT cutoff_day, updated_by, updated_at FROM billing_settings WHERE id = 1`);
    const value: BillingSettings = {
        cutoffDay: rows[0]?.cutoff_day ?? null,
        updatedBy: rows[0]?.updated_by ?? null,
        updatedAt: rows[0]?.updated_at ?? null,
    };
    cache = { value, at: Date.now() };
    return value;
};

export const updateBillingSettings = async (cutoffDay: unknown, userName: string | null): Promise<BillingSettings> => {
    await ensureSchema();
    let day: number | null = null;
    if (cutoffDay !== null && cutoffDay !== undefined && cutoffDay !== '' && Number(cutoffDay) !== 0) {
        day = Number(cutoffDay);
        if (!Number.isInteger(day) || day < 1 || day > 31) {
            throw new AppError(400, 'VALIDATION_ERROR', 'cutoffDay must be an integer 1–31 (or empty = end of month)');
        }
    }
    await query(
        `UPDATE billing_settings SET cutoff_day = $1, updated_by = $2, updated_at = NOW() WHERE id = 1`,
        [day, userName]
    );
    cache = null;
    return getBillingSettings();
};

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
/** month is 1-based; handles month overflow/underflow */
const norm = (y: number, m: number) => {
    const d = new Date(Date.UTC(y, m - 1, 1));
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 };
};
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Cut-off date (YYYY-MM-DD) of a billing month; day clamped to month length (e.g. 31 → 28/29 Feb). */
export const cutoffDateOf = (year: number, month: number, cutoffDay: number | null): string => {
    const { y, m } = norm(year, month);
    const last = daysIn(y, m);
    return ymd(y, m, cutoffDay ? Math.min(cutoffDay, last) : last);
};

const addDays = (date: string, days: number): string => {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
};

export interface BillingPeriod {
    /** billing month label YYYY-MM (the month whose cut-off ends the period) */
    month: string;
    cutoffDay: number | null;
    /** previous cut-off date — start reading = last reading up to 24:00 of this day */
    prevCutoff: string;
    /** this cut-off date — end reading = last reading up to 24:00 of this day */
    cutoff: string;
    /** first day covered by the bill (prevCutoff + 1) */
    startDate: string;
    /** last day covered by the bill (= cutoff) */
    endDate: string;
}

export const getBillingPeriod = (year: number, month: number, cutoffDay: number | null): BillingPeriod => {
    const { y, m } = norm(year, month);
    const prev = norm(y, m - 1);
    const prevCutoff = cutoffDateOf(prev.y, prev.m, cutoffDay);
    const cutoff = cutoffDateOf(y, m, cutoffDay);
    return {
        month: `${y}-${pad(m)}`,
        cutoffDay,
        prevCutoff,
        cutoff,
        startDate: addDays(prevCutoff, 1),
        endDate: cutoff,
    };
};

/** Reads year/month from the usual report query params (month=7&year=2026 or month=2026-07). */
export const parseYearMonth = (queryParams: any): { year: number; month: number } => {
    const now = new Date();
    const rawMonth = queryParams?.month != null ? String(queryParams.month) : '';
    const year = parseInt(queryParams?.year) || (rawMonth.includes('-') ? parseInt(rawMonth.split('-')[0]) : now.getFullYear());
    const month = parseInt(rawMonth.includes('-') ? rawMonth.split('-')[1] : rawMonth) || (now.getMonth() + 1);
    return { year, month };
};

/**
 * SQL: consumption between two cumulative readings with roll-over handling.
 * NULL when either reading is missing.
 */
export const rolloverSql = (curr: string, prev: string, maxKwh: string): string => `(
    CASE
        WHEN (${curr}) IS NULL OR (${prev}) IS NULL THEN NULL
        WHEN (${curr}) - (${prev}) >= 0 THEN (${curr}) - (${prev})
        WHEN COALESCE((${maxKwh}), 0) > 0 THEN GREATEST((${maxKwh}) + ((${curr}) - (${prev})), 0)
        ELSE 0
    END)`;

/** JS version of rolloverSql. */
export const rolloverDelta = (curr: number | null | undefined, prev: number | null | undefined, maxKwh: number | null | undefined): number | null => {
    if (curr === null || curr === undefined || prev === null || prev === undefined) return null;
    const c = Number(curr);
    const p = Number(prev);
    if (!Number.isFinite(c) || !Number.isFinite(p)) return null;
    const diff = c - p;
    if (diff >= 0) return diff;
    const max = Number(maxKwh || 0);
    return max > 0 ? Math.max(max + diff, 0) : 0;
};
