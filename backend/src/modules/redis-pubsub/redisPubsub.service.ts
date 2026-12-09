import { Response } from 'express';
import { pubClient, subClient, REDIS_ENABLED } from '../../config/redis';
import pool from '../../config/database';
import { parseSiteIds } from '../../utils/siteFilter';
import { RouteResult, routeMessage } from './ingest/handlers';
import { ensureRealtimeIngestSchema } from './ingest/schema';

/**
 * Also SUBSCRIBE legacy `{site}_{address}` channels (payload without datatype → PM3).
 * Publishers now use `{site}_{address}_{datatype}`, so this is off by default.
 */
const REDIS_SUBSCRIBE_LEGACY = process.env.REDIS_SUBSCRIBE_LEGACY === 'true';

// Track SSE clients per channel
const sseClientsMap: Map<string, Set<Response>> = new Map();
const subscribedChannels = new Set<string>();
/** Legacy exact meter channels `{site}_{address}` whose messages are persisted. */
const meterChannels = new Set<string>();
/** Meter patterns `{site}_{address}_*` whose messages are persisted. */
const meterPatterns = new Set<string>();
let syncPromise: Promise<void> | null = null;

const broadcast = (sseChannel: string, payload: Record<string, unknown>): void => {
    const clients = sseClientsMap.get(sseChannel);
    if (!clients || clients.size === 0) return;
    const data = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of clients) {
        client.write(data);
    }
};

const persist = async (channel: string, message: string): Promise<RouteResult | undefined> => {
    try {
        return await routeMessage(channel, message);
    } catch (error: any) {
        console.error(`❌ Redis ingest error on ${channel}:`, error.message);
        return undefined;
    }
};

const datatypeOf = (result?: RouteResult): string | undefined =>
    result && result.status !== 'invalid' ? result.header.datatype : undefined;

/** Exact-channel subscriptions: SSE clients and legacy meter channels. */
const handleChannelMessage = async (message: string, channel: string): Promise<void> => {
    const result = meterChannels.has(channel) ? await persist(channel, message) : undefined;
    broadcast(channel, { channel, message, datatype: datatypeOf(result) });
};

/**
 * Meter pattern subscriptions (`{meterChannel}_*`): persist via the datatype router, then
 * forward to SSE clients of the base channel (e.g. "1005_1"). Clients subscribed to the
 * exact channel already receive it through their own SUBSCRIBE.
 */
const handlePatternMessage = async (message: string, channel: string): Promise<void> => {
    const result = await persist(channel, message);
    if (result && result.status !== 'invalid' && result.header.baseChannel !== channel) {
        broadcast(result.header.baseChannel, { channel, message, datatype: result.header.datatype });
    }
};

const ensureRedisSubscription = async (channel: string): Promise<void> => {
    if (subscribedChannels.has(channel)) return;
    await subClient.subscribe(channel, handleChannelMessage);
    subscribedChannels.add(channel);
    console.log(`📡 Redis subscribed to channel: ${channel}`);
};

/**
 * Subscribe to a Redis channel and register an SSE client
 */
export const subscribeChannel = async (channel: string, res: Response): Promise<void> => {
    // Initialize client set for this channel if needed
    if (!sseClientsMap.has(channel)) {
        sseClientsMap.set(channel, new Set());
    }
    await ensureRedisSubscription(channel);

    // Add this SSE client
    const clients = sseClientsMap.get(channel)!;
    clients.add(res);
    console.log(`📡 SSE client connected to channel: ${channel} (total: ${clients.size})`);

    // Cleanup when client disconnects
    res.on('close', () => {
        clients.delete(res);
        console.log(`❌ SSE client disconnected from: ${channel} (remaining: ${clients.size})`);

        // Keep meter channels subscribed even when the last SSE client disconnects.
        if (clients.size === 0 && !meterChannels.has(channel)) {
            subClient.unsubscribe(channel).then(() => {
                subscribedChannels.delete(channel);
            }).catch(() => { });
            sseClientsMap.delete(channel);
            console.log(`🔕 Unsubscribed from channel: ${channel} (no more clients)`);
        }
    });
};

/**
 * Publish a message to a Redis channel
 */
export const publishMessage = async (channel: string, message: string): Promise<number> => {
    const payload = typeof message === 'string' ? message : JSON.stringify(message);
    const receivers = await pubClient.publish(channel, payload);
    return receivers;
};

/**
 * Get list of active channels (channels that have subscribers)
 */
export const getActiveChannels = async (): Promise<string[]> => {
    const channels = await pubClient.sendCommand(['PUBSUB', 'CHANNELS', '*']);
    if (Array.isArray(channels)) {
        return channels as string[];
    }
    return channels ? [String(channels)] : [];
};

/** Latest unacknowledged alarms for the realtime monitoring panel. */
export const getRealtimeAlerts = async (filters?: { siteId?: number | number[]; buildingId?: number; floor?: string; zoneId?: number }): Promise<any[]> => {
    await pool.query(`CREATE TABLE IF NOT EXISTS alarm_log (
        id BIGSERIAL PRIMARY KEY,
        alarm_config_id INTEGER REFERENCES alarm_config(alarm_config_id),
        meter_id INTEGER REFERENCES meter(meter_id),
        alarm_type VARCHAR(100),
        message TEXT NOT NULL,
        occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        acknowledged BOOLEAN NOT NULL DEFAULT false,
        acknowledged_at TIMESTAMPTZ,
        acknowledged_by VARCHAR(255),
        resolved_at TIMESTAMPTZ,
        resolved_by VARCHAR(255),
        metadata JSONB
    )`);

    const params: any[] = [];
    const filtersSql = ['al.acknowledged = false', 'm.is_active = true'];
    const alertSiteIds = parseSiteIds(filters?.siteId);
    if (alertSiteIds) { params.push(alertSiteIds); filtersSql.push(`m.site_id = ANY($${params.length}::int[])`); }
    if (filters?.buildingId) { params.push(filters.buildingId); filtersSql.push(`m.building_id = $${params.length}`); }
    if (filters?.floor !== undefined && filters?.floor !== '') { params.push(filters.floor); filtersSql.push(`m.floor::text = $${params.length}::text`); }
    if (filters?.zoneId) { params.push(filters.zoneId); filtersSql.push(`m.zone_id = $${params.length}`); }

    const result = await pool.query(
        `SELECT al.id, al.message, al.alarm_type, al.occurred_at, al.meter_id,
                m.meter_code, m.meter_name
         FROM alarm_log al
         JOIN meter m ON m.meter_id = al.meter_id
         WHERE ${filtersSql.join(' AND ')}
         ORDER BY al.occurred_at DESC, al.id DESC
         LIMIT 20`,
        params
    );
    return result.rows;
};




/**
 * Meter channel key (without datatype) from meter.site_el / meter.address.
 * meter.site_el holds the Redis channel of the meter (readers join `r.channel = m.site_el`):
 *   "1005_1"        → "1005_1"   (normal)
 *   "1005_1_PM3"    → "1005_1"   (datatype suffix entered by mistake → stripped)
 *   "1005" + addr 1 → "1005_1"   (older rows: site number only, address in its own column)
 *   "1021_10_55"    → "1021_10_55" (other numeric forms kept as-is)
 */
export const toMeterKey = (siteEl: unknown, address: unknown): string | null => {
    const el = String(siteEl ?? '').trim();
    if (!el) return null;
    if (/^\d+$/.test(el)) {
        const addr = String(address ?? '').trim();
        return /^\d+$/.test(addr) ? `${el}_${Number(addr)}` : null;
    }
    const withDatatype = /^(\d+_\d+)_[A-Za-z].*$/.exec(el);
    if (withDatatype) return withDatatype[1];
    return /^[\w-]+$/.test(el) ? el : null;
};

/**
 * Reconcile Redis subscriptions with active meters.
 * - PSUBSCRIBE `{meterChannel}_*` per meter (publisher format `{site}_{address}_{datatype}`)
 * - SUBSCRIBE `{meterChannel}` per meter when REDIS_SUBSCRIBE_LEGACY=true
 * Messages are persisted through the datatype router and broadcast to SSE clients.
 * Called on startup, after meter writes, and periodically (REDIS_SUBSCRIPTION_SYNC_MS).
 */
export const syncMeterSubscriptions = async (): Promise<void> => {
    if (!REDIS_ENABLED || !subClient.isReady) return;
    if (syncPromise) return syncPromise;

    syncPromise = (async () => {
        await ensureRealtimeIngestSchema();

        const result = await pool.query(
            `SELECT DISTINCT m.site_el::text AS site_el, m.address::text AS address
             FROM meter m
             JOIN sites s ON s.site_id = m.site_id
             WHERE m.site_el IS NOT NULL
               AND TRIM(m.site_el::text) != ''
               AND m.is_active = true
               AND s.site_status = true`
        );
        const keys = new Set<string>();
        for (const row of result.rows) {
            const key = toMeterKey(row.site_el, row.address);
            if (key) keys.add(key);
        }

        // Patterns: {meterChannel}_*
        const desiredPatterns = new Set([...keys].map((key) => `${key}_*`));
        const addedPatterns = [...desiredPatterns].filter((p) => !meterPatterns.has(p));
        const removedPatterns = [...meterPatterns].filter((p) => !desiredPatterns.has(p));
        for (const pattern of addedPatterns) {
            meterPatterns.add(pattern);
            try {
                await subClient.pSubscribe(pattern, handlePatternMessage);
            } catch (error) {
                meterPatterns.delete(pattern);
                throw error;
            }
        }
        for (const pattern of removedPatterns) {
            await subClient.pUnsubscribe(pattern);
            meterPatterns.delete(pattern);
        }

        // Legacy exact channels: {meterChannel}
        const desiredLegacy = REDIS_SUBSCRIBE_LEGACY ? keys : new Set<string>();
        const addedLegacy = [...desiredLegacy].filter((channel) => !meterChannels.has(channel));
        const removedLegacy = [...meterChannels].filter((channel) => !desiredLegacy.has(channel));
        // Mark first so messages arriving immediately after SUBSCRIBE are persisted.
        addedLegacy.forEach((channel) => meterChannels.add(channel));
        for (const channel of addedLegacy) {
            try {
                await ensureRedisSubscription(channel);
            } catch (error) {
                meterChannels.delete(channel);
                throw error;
            }
        }
        for (const channel of removedLegacy) {
            meterChannels.delete(channel);
            const hasSseClients = (sseClientsMap.get(channel)?.size ?? 0) > 0;
            if (!hasSseClients && subscribedChannels.has(channel)) {
                await subClient.unsubscribe(channel);
                subscribedChannels.delete(channel);
                sseClientsMap.delete(channel);
            }
        }

        const changed = addedPatterns.length + removedPatterns.length + addedLegacy.length + removedLegacy.length;
        if (changed) {
            console.log(
                `📡 Meter subscriptions synced: patterns +${addedPatterns.length}/-${removedPatterns.length} (total ${meterPatterns.size})` +
                (REDIS_SUBSCRIBE_LEGACY ? `, legacy +${addedLegacy.length}/-${removedLegacy.length} (total ${meterChannels.size})` : '')
            );
        }
    })().finally(() => {
        syncPromise = null;
    });

    return syncPromise;
};

export const autoSubscribeFromMeterTable = syncMeterSubscriptions;

/**
 * Get the latest reading for each meter from meter_data_realtime,
 * enriched with meter metadata (name, location, site, building, zone)
 * via realtime_meter_map + meter table.
 */
export const getLatestRealtimeData = async (filters?: { siteId?: number | number[]; buildingId?: number; floor?: string; zoneId?: number }): Promise<any[]> => {
    const params: any[] = [];
    let whereClause = '';

    const latestSiteIds = parseSiteIds(filters?.siteId);
    if (latestSiteIds) {
        params.push(latestSiteIds);
        whereClause += ` AND m.site_id = ANY($${params.length}::int[])`;
    }
    if (filters?.buildingId) {
        params.push(filters.buildingId);
        whereClause += ` AND m.building_id = $${params.length}`;
    }
    if (filters?.floor !== undefined && filters?.floor !== '') {
        params.push(filters.floor);
        whereClause += ` AND m.floor::text = $${params.length}::text`;
    }
    if (filters?.zoneId) {
        params.push(filters.zoneId);
        whereClause += ` AND m.zone_id = $${params.length}`;
    }

    const result = await pool.query(
        `WITH meter_scope AS (
            SELECT
                m.meter_id, m.meter_code, m.meter_name, m.room_code, m.room_name,
                m.site_id, m.building_id, m.zone_id, m.floor, m.loop_id,
                m.status AS meter_status, m.is_active,
                m.meter_type_id, mt.meter_type_name, mt.icon_name,
                m.meter_sub_type_id, mst.sub_type_name,
                m.site_el, m.address,
                s.site_name,
                b.building_name,
                z.zone_name,
                rmm.id AS rmm_id,
                rmm.realtime_site_id AS rmm_site_id,
                rmm.realtime_address_id AS rmm_address_id
            FROM meter m
            LEFT JOIN realtime_meter_map rmm
                ON rmm.meter_id = m.meter_id
               AND rmm.is_active = true
            LEFT JOIN meter_type mt ON m.meter_type_id = mt.meter_type_id
            LEFT JOIN meter_sub_type mst ON m.meter_sub_type_id = mst.meter_sub_type_id
            LEFT JOIN sites s ON m.site_id = s.site_id
            LEFT JOIN buildings b ON m.building_id = b.building_id
            LEFT JOIN zones z ON m.zone_id = z.zone_id
            WHERE m.is_active IS DISTINCT FROM false
                ${whereClause}
        ),
        recent_rt AS (
            SELECT
                r.id, r.channel, r.site_id AS realtime_site_id, r.address_id AS realtime_address_id,
                r.device, r.code, r.type,
                r.vl1, r.vl2, r.vl3, r.vl12, r.vl23, r.vl31,
                r.il1, r.il2, r.il3,
                r.kw1, r.kw2, r.kw3, r.kw_3ph,
                r.kvar1, r.kvar2, r.kvar3, r.kvar_3ph,
                r.kva1, r.kva2, r.kva3, r.kva_3ph,
                r.pf1, r.pf2, r.pf3,
                r.hz, r.import_kwhr,
                r.device_datetime, r.received_at
            FROM meter_data_realtime r
            WHERE r.received_at >= NOW() - INTERVAL '2 days'
        ),
        latest_readings AS (
            SELECT DISTINCT ON (r.realtime_site_id, r.realtime_address_id)
                r.*
            FROM recent_rt r
            ORDER BY r.realtime_site_id, r.realtime_address_id, r.device_datetime DESC
        ),
        latest_nonzero_realtime AS (
            SELECT DISTINCT ON (r.realtime_site_id, r.realtime_address_id)
                r.channel, r.realtime_site_id, r.realtime_address_id,
                r.device_datetime AS last_nonzero_datetime,
                r.received_at AS last_nonzero_received_at
            FROM recent_rt r
            WHERE COALESCE(r.vl1,0) > 0 OR COALESCE(r.vl2,0) > 0 OR COALESCE(r.vl3,0) > 0
               OR COALESCE(r.il1,0) > 0 OR COALESCE(r.il2,0) > 0 OR COALESCE(r.il3,0) > 0
               OR COALESCE(r.kw_3ph,0) > 0 OR COALESCE(r.kva_3ph,0) > 0
               OR COALESCE(r.hz,0) > 0 OR COALESCE(r.import_kwhr,0) > 0
            ORDER BY r.realtime_site_id, r.realtime_address_id, r.device_datetime DESC
        )
        SELECT
            m.meter_id, m.meter_code, m.meter_name, m.room_code, m.room_name,
            m.site_id, m.building_id, m.zone_id, m.floor, m.loop_id,
            m.meter_status, m.is_active,
            m.meter_type_id, m.meter_type_name, m.icon_name,
            m.meter_sub_type_id, m.sub_type_name,
            m.site_name,
            m.building_name,
            m.zone_name,
            lr.id, lr.channel, lr.device, lr.code, lr.type,
            COALESCE(la.energy_volt_p1, lr.vl1, 0) AS vl1,
            COALESCE(la.energy_volt_p2, lr.vl2, 0) AS vl2,
            COALESCE(la.energy_volt_p3, lr.vl3, 0) AS vl3,
            COALESCE(la.energy_volt_l1, lr.vl12, 0) AS vl12,
            COALESCE(la.energy_volt_l2, lr.vl23, 0) AS vl23,
            COALESCE(la.energy_volt_l3, lr.vl31, 0) AS vl31,
            COALESCE(la.energy_amp1, lr.il1, 0) AS il1,
            COALESCE(la.energy_amp2, lr.il2, 0) AS il2,
            COALESCE(la.energy_amp3, lr.il3, 0) AS il3,
            COALESCE(lr.kw1, 0) AS kw1,
            COALESCE(lr.kw2, 0) AS kw2,
            COALESCE(lr.kw3, 0) AS kw3,
            COALESCE(la.energy_kw, lr.kw_3ph, 0) AS kw_3ph,
            COALESCE(lr.kvar1, 0) AS kvar1,
            COALESCE(lr.kvar2, 0) AS kvar2,
            COALESCE(lr.kvar3, 0) AS kvar3,
            COALESCE(la.energy_kvar, lr.kvar_3ph, 0) AS kvar_3ph,
            COALESCE(lr.kva1, 0) AS kva1,
            COALESCE(lr.kva2, 0) AS kva2,
            COALESCE(lr.kva3, 0) AS kva3,
            COALESCE(la.energy_kva, lr.kva_3ph, 0) AS kva_3ph,
            COALESCE(la.energy_pf1, lr.pf1, 0) AS pf1,
            COALESCE(la.energy_pf2, lr.pf2, 0) AS pf2,
            COALESCE(la.energy_pf3, lr.pf3, 0) AS pf3,
            COALESCE(la.energy_frequency, lr.hz, 0) AS hz,
            COALESCE(la.energy_kwh, lr.import_kwhr, 0) AS import_kwhr,
            COALESCE(la.date_keep, lr.device_datetime, lr.received_at) AS device_datetime,
            COALESCE(la.date_keep, lr.received_at, lr.device_datetime) AS received_at,
            COALESCE(la.date_keep, lnr.last_nonzero_datetime, lna.last_actual_nonzero_datetime, lr.device_datetime) AS last_nonzero_datetime,
            COALESCE(la.date_keep, lnr.last_nonzero_received_at, lna.last_actual_nonzero_datetime, lr.received_at) AS last_nonzero_received_at,
            CASE WHEN (
                COALESCE(la.energy_volt_p1, lr.vl1, 0) = 0 AND COALESCE(la.energy_volt_p2, lr.vl2, 0) = 0 AND COALESCE(la.energy_volt_p3, lr.vl3, 0) = 0
                AND COALESCE(la.energy_amp1, lr.il1, 0) = 0 AND COALESCE(la.energy_amp2, lr.il2, 0) = 0 AND COALESCE(la.energy_amp3, lr.il3, 0) = 0
                AND COALESCE(la.energy_kw, lr.kw_3ph, 0) = 0 AND COALESCE(la.energy_kva, lr.kva_3ph, 0) = 0
                AND COALESCE(la.energy_frequency, lr.hz, 0) = 0 AND COALESCE(la.energy_kwh, lr.import_kwhr, 0) = 0
            ) THEN true ELSE false
            END AS is_all_zero,
            CASE
                WHEN la.meter_id IS NOT NULL THEN '15min'
                WHEN lr.id IS NOT NULL THEN 'realtime'
                ELSE 'none'
            END AS data_source,
            CASE WHEN (lr.received_at >= NOW() - INTERVAL '2 minutes' OR lr.device_datetime >= NOW() - INTERVAL '2 minutes') THEN true ELSE false END AS is_online_stream,
            lr.received_at AS realtime_received_at,
            la.date_keep AS actual_date_keep
        FROM meter_scope m
        LEFT JOIN latest_readings lr
            ON (m.rmm_id IS NOT NULL AND lr.realtime_site_id = m.rmm_site_id AND lr.realtime_address_id = m.rmm_address_id)
            OR (m.rmm_id IS NULL AND (lr.channel = m.site_el::text OR (lr.realtime_site_id::text = m.site_el::text AND lr.realtime_address_id::text = m.address::text)))
        LEFT JOIN latest_nonzero_realtime lnr
            ON (m.rmm_id IS NOT NULL AND lnr.realtime_site_id = m.rmm_site_id AND lnr.realtime_address_id = m.rmm_address_id)
            OR (m.rmm_id IS NULL AND (lnr.channel = m.site_el::text OR (lnr.realtime_site_id::text = m.site_el::text AND lnr.realtime_address_id::text = m.address::text)))
        LEFT JOIN LATERAL (
            SELECT
                d.meter_id, d.date_keep, d.energy_kwh, d.energy_kw, d.energy_kva, d.energy_kvar,
                d.energy_frequency, d.energy_volt_p1, d.energy_volt_p2, d.energy_volt_p3,
                d.energy_volt_l1, d.energy_volt_l2, d.energy_volt_l3,
                d.energy_amp1, d.energy_amp2, d.energy_amp3,
                d.energy_pf1, d.energy_pf2, d.energy_pf3, d.status
            FROM actual_meter_data d
            WHERE d.meter_id = m.meter_id
            ORDER BY d.date_keep DESC
            LIMIT 1
        ) la ON true
        LEFT JOIN LATERAL (
            SELECT d.date_keep AS last_actual_nonzero_datetime
            FROM actual_meter_data d
            WHERE d.meter_id = m.meter_id
              AND d.date_keep >= NOW() - INTERVAL '30 days'
              AND (
                  COALESCE(d.energy_kwh, 0) > 0
                  OR COALESCE(d.energy_kw, 0) > 0
                  OR COALESCE(d.energy_volt_p1, 0) > 0
                  OR COALESCE(d.energy_amp1, 0) > 0
              )
            ORDER BY d.date_keep DESC
            LIMIT 1
        ) lna ON true
        ORDER BY m.site_name, m.building_name, COALESCE(m.floor, '0'), m.meter_code`,
        params
    );
    return result.rows;
};

/**
 * Get realtime history data for chart display.
 * Returns time-bucketed aggregated data from meter_data_realtime
 * for the last N minutes (default 1440 minutes / 24h).
 */
export const getRealtimeHistory = async (filters?: {
    minutes?: number;
    siteId?: number | number[];
    buildingId?: number;
    floor?: string;
    zoneId?: number;
}): Promise<any[]> => {
    const minutes = filters?.minutes || 1440;
    const params: any[] = [minutes];
    let whereClause = '';

    const historySiteIds = parseSiteIds(filters?.siteId);
    if (historySiteIds) {
        params.push(historySiteIds);
        whereClause += ` AND m.site_id = ANY($${params.length}::int[])`;
    }
    if (filters?.buildingId) {
        params.push(filters.buildingId);
        whereClause += ` AND m.building_id = $${params.length}`;
    }
    if (filters?.floor !== undefined && filters?.floor !== '') {
        params.push(filters.floor);
        whereClause += ` AND m.floor::text = $${params.length}::text`;
    }
    if (filters?.zoneId) {
        params.push(filters.zoneId);
        whereClause += ` AND m.zone_id = $${params.length}`;
    }

    // Try actual_meter_data first (15-min summary logs)
    const actualResult = await pool.query(
        `SELECT
            to_char(d.date_keep AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD"T"HH24:MI:SS') AS t,
            to_char(d.date_keep AT TIME ZONE 'Asia/Bangkok', 'HH24:MI') AS time,
            m.meter_id, m.meter_code, m.meter_name, m.room_code,
            ROUND(COALESCE(d.energy_kw, 0)::numeric, 2)::float AS kw_3ph,
            ROUND(COALESCE(d.energy_kva, 0)::numeric, 2)::float AS kva_3ph,
            ROUND(COALESCE(d.energy_volt_p1, 0)::numeric, 1)::float AS vl1,
            ROUND(COALESCE(d.energy_volt_p2, 0)::numeric, 1)::float AS vl2,
            ROUND(COALESCE(d.energy_volt_p3, 0)::numeric, 1)::float AS vl3,
            ROUND(COALESCE(d.energy_amp1, 0)::numeric, 2)::float AS il1,
            ROUND(COALESCE(d.energy_amp2, 0)::numeric, 2)::float AS il2,
            ROUND(COALESCE(d.energy_amp3, 0)::numeric, 2)::float AS il3,
            ROUND(COALESCE(d.energy_pf1, 0)::numeric, 3)::float AS pf1,
            ROUND(COALESCE(d.energy_pf2, 0)::numeric, 3)::float AS pf2,
            ROUND(COALESCE(d.energy_pf3, 0)::numeric, 3)::float AS pf3,
            CASE 
                WHEN COALESCE(d.energy_volt_p2, 0) = 0 AND COALESCE(d.energy_volt_p3, 0) = 0 THEN ROUND(COALESCE(d.energy_volt_p1, 0)::numeric, 1)::float
                ELSE ROUND(((COALESCE(d.energy_volt_p1, 0) + COALESCE(d.energy_volt_p2, 0) + COALESCE(d.energy_volt_p3, 0)) / 3.0)::numeric, 1)::float
            END AS avg_voltage,
            CASE
                WHEN COALESCE(d.energy_amp2, 0) = 0 AND COALESCE(d.energy_amp3, 0) = 0 THEN ROUND(COALESCE(d.energy_amp1, 0)::numeric, 2)::float
                ELSE ROUND(((COALESCE(d.energy_amp1, 0) + COALESCE(d.energy_amp2, 0) + COALESCE(d.energy_amp3, 0)) / 3.0)::numeric, 2)::float
            END AS avg_current,
            CASE
                WHEN COALESCE(d.energy_pf2, 0) = 0 AND COALESCE(d.energy_pf3, 0) = 0 THEN ROUND(COALESCE(d.energy_pf1, 0)::numeric, 3)::float
                ELSE ROUND(((COALESCE(d.energy_pf1, 0) + COALESCE(d.energy_pf2, 0) + COALESCE(d.energy_pf3, 0)) / 3.0)::numeric, 3)::float
            END AS avg_pf,
            ROUND(COALESCE(d.energy_frequency, 0)::numeric, 2)::float AS hz,
            1 AS readings
        FROM actual_meter_data d
        JOIN meter m ON m.meter_id = d.meter_id
        WHERE m.is_active IS DISTINCT FROM false
          AND d.date_keep >= NOW() - ($1 || ' minutes')::interval
          ${whereClause}
        ORDER BY d.date_keep ASC, m.meter_code`,
        params
    );

    if (actualResult.rows.length > 0) {
        return actualResult.rows;
    }

    // Fallback: use the last reading in each 15-minute bucket, matching actual_meter_data.
    const result = await pool.query(
        `WITH mapped_readings AS (
            SELECT
                to_timestamp(floor(extract(epoch from r.received_at) / 900) * 900) AS bucket,
                COALESCE(rmm.meter_id, m_fallback.meter_id) AS meter_id,
                r.received_at, r.id,
                r.kw_3ph, r.kva_3ph, r.kvar_3ph,
                r.vl1, r.vl2, r.vl3,
                r.il1, r.il2, r.il3,
                r.pf1, r.pf2, r.pf3,
                r.hz, r.import_kwhr
            FROM meter_data_realtime r
            LEFT JOIN realtime_meter_map rmm
                ON rmm.realtime_site_id = r.site_id
               AND rmm.realtime_address_id = r.address_id
               AND rmm.is_active = true
               AND (rmm.channel IS NULL OR rmm.channel = r.channel)
            LEFT JOIN meter m_fallback
                ON (m_fallback.site_el::text = r.channel OR (m_fallback.site_el::text = r.site_id::text AND m_fallback.address::text = r.address_id::text))
               AND rmm.id IS NULL
            WHERE r.received_at >= NOW() - ($1 || ' minutes')::interval
              AND COALESCE(rmm.meter_id, m_fallback.meter_id) IS NOT NULL
        ), ranked_readings AS (
            SELECT mr.*,
                ROW_NUMBER() OVER (
                    PARTITION BY mr.bucket, mr.meter_id
                    ORDER BY mr.received_at DESC, mr.id DESC
                ) AS latest_rank,
                COUNT(*) OVER (PARTITION BY mr.bucket, mr.meter_id)::int AS readings
            FROM mapped_readings mr
        )
        SELECT
            to_char(mr.bucket AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD"T"HH24:MI:SS') AS t,
            to_char(mr.bucket AT TIME ZONE 'Asia/Bangkok', 'HH24:MI') AS time,
            m.meter_id, m.meter_code, m.meter_name, m.room_code,
            ROUND(mr.kw_3ph::numeric, 2)::float AS kw_3ph,
            ROUND(mr.kva_3ph::numeric, 2)::float AS kva_3ph,
            ROUND(mr.vl1::numeric, 1)::float AS vl1,
            ROUND(mr.vl2::numeric, 1)::float AS vl2,
            ROUND(mr.vl3::numeric, 1)::float AS vl3,
            ROUND(mr.il1::numeric, 2)::float AS il1,
            ROUND(mr.il2::numeric, 2)::float AS il2,
            ROUND(mr.il3::numeric, 2)::float AS il3,
            ROUND(mr.pf1::numeric, 3)::float AS pf1,
            ROUND(mr.pf2::numeric, 3)::float AS pf2,
            ROUND(mr.pf3::numeric, 3)::float AS pf3,
            CASE 
                WHEN mr.vl2 = 0 AND mr.vl3 = 0 THEN ROUND(mr.vl1::numeric, 1)::float
                ELSE ROUND(((mr.vl1 + mr.vl2 + mr.vl3) / 3.0)::numeric, 1)::float
            END AS avg_voltage,
            CASE
                WHEN mr.il2 = 0 AND mr.il3 = 0 THEN ROUND(mr.il1::numeric, 2)::float
                ELSE ROUND(((mr.il1 + mr.il2 + mr.il3) / 3.0)::numeric, 2)::float
            END AS avg_current,
            CASE
                WHEN mr.pf2 = 0 AND mr.pf3 = 0 THEN ROUND(mr.pf1::numeric, 3)::float
                ELSE ROUND(((mr.pf1 + mr.pf2 + mr.pf3) / 3.0)::numeric, 3)::float
            END AS avg_pf,
            ROUND(mr.hz::numeric, 2)::float AS hz,
            mr.readings
        FROM ranked_readings mr
        JOIN meter m ON m.meter_id = mr.meter_id
        WHERE m.is_active IS DISTINCT FROM false
            AND mr.latest_rank = 1
            ${whereClause}
        ORDER BY mr.bucket, m.meter_code`,
        params
    );
    return result.rows;
};

/**
 * Get 15-minute interval summary history for a specific meter.
 * Fetches 15-minute log records from actual_meter_data or aggregates from meter_data_realtime.
 */
export const getMeterRealtimeHistory = async (filters: {
    meterId: number;
    minutes?: number;
}): Promise<any[]> => {
    const minutes = filters.minutes || 1440;
    const params: any[] = [minutes, filters.meterId];

    // Determine aggregation level for actual_meter_data based on requested time range:
    // - Year (> 30 days): daily aggregation (date_trunc('day'))
    // - Month (> 7 days): hourly aggregation (date_trunc('hour'))
    // - 24h & 7d: 15-minute intervals
    let actualQuery: string;
    let fallbackBucketSeconds = 900;

    if (minutes > 43200) {
        fallbackBucketSeconds = 86400; // 1 day
        actualQuery = `
            SELECT
                to_char(date_trunc('day', d.date_keep AT TIME ZONE 'Asia/Bangkok'), 'YYYY-MM-DD"T"HH24:MI:SS') AS t,
                to_char(date_trunc('day', d.date_keep AT TIME ZONE 'Asia/Bangkok'), 'DD/MM') AS time,
                to_char(date_trunc('day', d.date_keep AT TIME ZONE 'Asia/Bangkok'), 'DD/MM/YY') AS full_time,
                ROUND(AVG(COALESCE(d.energy_kw, 0))::numeric, 2)::float AS kw_3ph,
                ROUND(AVG(COALESCE(d.energy_kva, 0))::numeric, 2)::float AS kva_3ph,
                ROUND(AVG(COALESCE(d.energy_kvar, 0))::numeric, 2)::float AS kvar_3ph,
                ROUND(AVG(COALESCE(d.energy_volt_p1, 0))::numeric, 1)::float AS vl1,
                ROUND(AVG(COALESCE(d.energy_volt_p2, 0))::numeric, 1)::float AS vl2,
                ROUND(AVG(COALESCE(d.energy_volt_p3, 0))::numeric, 1)::float AS vl3,
                ROUND(AVG(((COALESCE(d.energy_volt_p1, 0) + COALESCE(d.energy_volt_p2, 0) + COALESCE(d.energy_volt_p3, 0)) / 3.0))::numeric, 1)::float AS avg_voltage,
                ROUND(AVG(COALESCE(d.energy_volt_l1, 0))::numeric, 1)::float AS vl12,
                ROUND(AVG(COALESCE(d.energy_volt_l2, 0))::numeric, 1)::float AS vl23,
                ROUND(AVG(COALESCE(d.energy_volt_l3, 0))::numeric, 1)::float AS vl31,
                ROUND(AVG(COALESCE(d.energy_amp1, 0))::numeric, 2)::float AS il1,
                ROUND(AVG(COALESCE(d.energy_amp2, 0))::numeric, 2)::float AS il2,
                ROUND(AVG(COALESCE(d.energy_amp3, 0))::numeric, 2)::float AS il3,
                ROUND(AVG(((COALESCE(d.energy_amp1, 0) + COALESCE(d.energy_amp2, 0) + COALESCE(d.energy_amp3, 0)) / 3.0))::numeric, 2)::float AS avg_current,
                ROUND(AVG(COALESCE(d.energy_pf1, 0))::numeric, 3)::float AS pf1,
                ROUND(AVG(COALESCE(d.energy_pf2, 0))::numeric, 3)::float AS pf2,
                ROUND(AVG(COALESCE(d.energy_pf3, 0))::numeric, 3)::float AS pf3,
                ROUND(AVG(((COALESCE(d.energy_pf1, 0) + COALESCE(d.energy_pf2, 0) + COALESCE(d.energy_pf3, 0)) / 3.0))::numeric, 3)::float AS avg_pf,
                ROUND(AVG(COALESCE(d.energy_frequency, 0))::numeric, 2)::float AS hz,
                ROUND(MAX(COALESCE(d.energy_kwh, 0))::numeric, 1)::float AS import_kwhr,
                COUNT(*)::int AS readings
            FROM actual_meter_data d
            WHERE d.meter_id = $2
              AND d.date_keep >= NOW() - ($1 || ' minutes')::interval
            GROUP BY date_trunc('day', d.date_keep AT TIME ZONE 'Asia/Bangkok')
            ORDER BY date_trunc('day', d.date_keep AT TIME ZONE 'Asia/Bangkok') ASC
        `;
    } else if (minutes > 10080) {
        fallbackBucketSeconds = 3600; // 1 hour
        actualQuery = `
            SELECT
                to_char(date_trunc('hour', d.date_keep AT TIME ZONE 'Asia/Bangkok'), 'YYYY-MM-DD"T"HH24:MI:SS') AS t,
                to_char(date_trunc('hour', d.date_keep AT TIME ZONE 'Asia/Bangkok'), 'DD/MM HH24:MI') AS time,
                to_char(date_trunc('hour', d.date_keep AT TIME ZONE 'Asia/Bangkok'), 'DD/MM HH24:MI') AS full_time,
                ROUND(AVG(COALESCE(d.energy_kw, 0))::numeric, 2)::float AS kw_3ph,
                ROUND(AVG(COALESCE(d.energy_kva, 0))::numeric, 2)::float AS kva_3ph,
                ROUND(AVG(COALESCE(d.energy_kvar, 0))::numeric, 2)::float AS kvar_3ph,
                ROUND(AVG(COALESCE(d.energy_volt_p1, 0))::numeric, 1)::float AS vl1,
                ROUND(AVG(COALESCE(d.energy_volt_p2, 0))::numeric, 1)::float AS vl2,
                ROUND(AVG(COALESCE(d.energy_volt_p3, 0))::numeric, 1)::float AS vl3,
                ROUND(AVG(((COALESCE(d.energy_volt_p1, 0) + COALESCE(d.energy_volt_p2, 0) + COALESCE(d.energy_volt_p3, 0)) / 3.0))::numeric, 1)::float AS avg_voltage,
                ROUND(AVG(COALESCE(d.energy_volt_l1, 0))::numeric, 1)::float AS vl12,
                ROUND(AVG(COALESCE(d.energy_volt_l2, 0))::numeric, 1)::float AS vl23,
                ROUND(AVG(COALESCE(d.energy_volt_l3, 0))::numeric, 1)::float AS vl31,
                ROUND(AVG(COALESCE(d.energy_amp1, 0))::numeric, 2)::float AS il1,
                ROUND(AVG(COALESCE(d.energy_amp2, 0))::numeric, 2)::float AS il2,
                ROUND(AVG(COALESCE(d.energy_amp3, 0))::numeric, 2)::float AS il3,
                ROUND(AVG(((COALESCE(d.energy_amp1, 0) + COALESCE(d.energy_amp2, 0) + COALESCE(d.energy_amp3, 0)) / 3.0))::numeric, 2)::float AS avg_current,
                ROUND(AVG(COALESCE(d.energy_pf1, 0))::numeric, 3)::float AS pf1,
                ROUND(AVG(COALESCE(d.energy_pf2, 0))::numeric, 3)::float AS pf2,
                ROUND(AVG(COALESCE(d.energy_pf3, 0))::numeric, 3)::float AS pf3,
                ROUND(AVG(((COALESCE(d.energy_pf1, 0) + COALESCE(d.energy_pf2, 0) + COALESCE(d.energy_pf3, 0)) / 3.0))::numeric, 3)::float AS avg_pf,
                ROUND(AVG(COALESCE(d.energy_frequency, 0))::numeric, 2)::float AS hz,
                ROUND(MAX(COALESCE(d.energy_kwh, 0))::numeric, 1)::float AS import_kwhr,
                COUNT(*)::int AS readings
            FROM actual_meter_data d
            WHERE d.meter_id = $2
              AND d.date_keep >= NOW() - ($1 || ' minutes')::interval
            GROUP BY date_trunc('hour', d.date_keep AT TIME ZONE 'Asia/Bangkok')
            ORDER BY date_trunc('hour', d.date_keep AT TIME ZONE 'Asia/Bangkok') ASC
        `;
    } else {
        actualQuery = `
            SELECT
                to_char(d.date_keep AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD"T"HH24:MI:SS') AS t,
                to_char(d.date_keep AT TIME ZONE 'Asia/Bangkok', 'HH24:MI') AS time,
                to_char(d.date_keep AT TIME ZONE 'Asia/Bangkok', 'DD/MM HH24:MI') AS full_time,
                ROUND(COALESCE(d.energy_kw, 0)::numeric, 2)::float AS kw_3ph,
                ROUND(COALESCE(d.energy_kva, 0)::numeric, 2)::float AS kva_3ph,
                ROUND(COALESCE(d.energy_kvar, 0)::numeric, 2)::float AS kvar_3ph,
                ROUND(COALESCE(d.energy_volt_p1, 0)::numeric, 1)::float AS vl1,
                ROUND(COALESCE(d.energy_volt_p2, 0)::numeric, 1)::float AS vl2,
                ROUND(COALESCE(d.energy_volt_p3, 0)::numeric, 1)::float AS vl3,
                ROUND(((COALESCE(d.energy_volt_p1, 0) + COALESCE(d.energy_volt_p2, 0) + COALESCE(d.energy_volt_p3, 0)) / 3.0)::numeric, 1)::float AS avg_voltage,
                ROUND(COALESCE(d.energy_volt_l1, 0)::numeric, 1)::float AS vl12,
                ROUND(COALESCE(d.energy_volt_l2, 0)::numeric, 1)::float AS vl23,
                ROUND(COALESCE(d.energy_volt_l3, 0)::numeric, 1)::float AS vl31,
                ROUND(COALESCE(d.energy_amp1, 0)::numeric, 2)::float AS il1,
                ROUND(COALESCE(d.energy_amp2, 0)::numeric, 2)::float AS il2,
                ROUND(COALESCE(d.energy_amp3, 0)::numeric, 2)::float AS il3,
                ROUND(((COALESCE(d.energy_amp1, 0) + COALESCE(d.energy_amp2, 0) + COALESCE(d.energy_amp3, 0)) / 3.0)::numeric, 2)::float AS avg_current,
                ROUND(COALESCE(d.energy_pf1, 0)::numeric, 3)::float AS pf1,
                ROUND(COALESCE(d.energy_pf2, 0)::numeric, 3)::float AS pf2,
                ROUND(COALESCE(d.energy_pf3, 0)::numeric, 3)::float AS pf3,
                ROUND(((COALESCE(d.energy_pf1, 0) + COALESCE(d.energy_pf2, 0) + COALESCE(d.energy_pf3, 0)) / 3.0)::numeric, 3)::float AS avg_pf,
                ROUND(COALESCE(d.energy_frequency, 0)::numeric, 2)::float AS hz,
                ROUND(COALESCE(d.energy_kwh, 0)::numeric, 1)::float AS import_kwhr,
                1 AS readings
            FROM actual_meter_data d
            WHERE d.meter_id = $2
              AND d.date_keep >= NOW() - ($1 || ' minutes')::interval
            ORDER BY d.date_keep ASC
        `;
    }

    // 1. Check actual_meter_data for official summary intervals
    const actualResult = await pool.query(actualQuery, params);

    if (actualResult.rows.length > 0) {
        return actualResult.rows;
    }

    // The 15-minute fallback must use the last packet in the bucket, like the
    // persisted summary. Longer chart ranges retain their existing rollups.
    if (fallbackBucketSeconds === 900) {
        const latestResult = await pool.query(
            `WITH mapped_readings AS (
                SELECT
                    to_timestamp(floor(extract(epoch from r.received_at) / 900) * 900) AS bucket,
                    r.received_at, r.id,
                    r.kw1, r.kw2, r.kw3, r.kw_3ph,
                    r.kva1, r.kva2, r.kva3, r.kva_3ph,
                    r.kvar1, r.kvar2, r.kvar3, r.kvar_3ph,
                    r.vl1, r.vl2, r.vl3,
                    r.vl12, r.vl23, r.vl31,
                    r.il1, r.il2, r.il3,
                    r.pf1, r.pf2, r.pf3,
                    r.hz, r.import_kwhr
                FROM meter_data_realtime r
                LEFT JOIN realtime_meter_map rmm
                    ON rmm.realtime_site_id = r.site_id
                   AND rmm.realtime_address_id = r.address_id
                   AND rmm.is_active = true
                   AND (rmm.channel IS NULL OR rmm.channel = r.channel)
                LEFT JOIN meter m_fallback
                    ON (m_fallback.site_el::text = r.channel OR (m_fallback.site_el::text = r.site_id::text AND m_fallback.address::text = r.address_id::text))
                   AND rmm.id IS NULL
                WHERE r.received_at >= NOW() - ($1 || ' minutes')::interval
                  AND COALESCE(rmm.meter_id, m_fallback.meter_id) = $2
            ), ranked_readings AS (
                SELECT mr.*,
                    ROW_NUMBER() OVER (
                        PARTITION BY mr.bucket
                        ORDER BY mr.received_at DESC, mr.id DESC
                    ) AS latest_rank,
                    COUNT(*) OVER (PARTITION BY mr.bucket)::int AS readings
                FROM mapped_readings mr
            )
            SELECT
                to_char(mr.bucket AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD"T"HH24:MI:SS') AS t,
                to_char(mr.bucket AT TIME ZONE 'Asia/Bangkok', 'HH24:MI') AS time,
                to_char(mr.bucket AT TIME ZONE 'Asia/Bangkok', 'DD/MM HH24:MI') AS full_time,
                ROUND(mr.kw_3ph::numeric, 2)::float AS kw_3ph,
                ROUND(mr.kw1::numeric, 2)::float AS kw1,
                ROUND(mr.kw2::numeric, 2)::float AS kw2,
                ROUND(mr.kw3::numeric, 2)::float AS kw3,
                ROUND(mr.kva_3ph::numeric, 2)::float AS kva_3ph,
                ROUND(mr.kva1::numeric, 2)::float AS kva1,
                ROUND(mr.kva2::numeric, 2)::float AS kva2,
                ROUND(mr.kva3::numeric, 2)::float AS kva3,
                ROUND(mr.kvar_3ph::numeric, 2)::float AS kvar_3ph,
                ROUND(mr.kvar1::numeric, 2)::float AS kvar1,
                ROUND(mr.kvar2::numeric, 2)::float AS kvar2,
                ROUND(mr.kvar3::numeric, 2)::float AS kvar3,
                ROUND(mr.vl1::numeric, 1)::float AS vl1,
                ROUND(mr.vl2::numeric, 1)::float AS vl2,
                ROUND(mr.vl3::numeric, 1)::float AS vl3,
                ROUND(((mr.vl1 + mr.vl2 + mr.vl3) / 3.0)::numeric, 1)::float AS avg_voltage,
                ROUND(mr.vl12::numeric, 1)::float AS vl12,
                ROUND(mr.vl23::numeric, 1)::float AS vl23,
                ROUND(mr.vl31::numeric, 1)::float AS vl31,
                ROUND(mr.il1::numeric, 2)::float AS il1,
                ROUND(mr.il2::numeric, 2)::float AS il2,
                ROUND(mr.il3::numeric, 2)::float AS il3,
                ROUND(((mr.il1 + mr.il2 + mr.il3) / 3.0)::numeric, 2)::float AS avg_current,
                ROUND(mr.pf1::numeric, 3)::float AS pf1,
                ROUND(mr.pf2::numeric, 3)::float AS pf2,
                ROUND(mr.pf3::numeric, 3)::float AS pf3,
                ROUND(((mr.pf1 + mr.pf2 + mr.pf3) / 3.0)::numeric, 3)::float AS avg_pf,
                ROUND(mr.hz::numeric, 2)::float AS hz,
                ROUND(mr.import_kwhr::numeric, 1)::float AS import_kwhr,
                mr.readings
            FROM ranked_readings mr
            WHERE mr.latest_rank = 1
            ORDER BY mr.bucket ASC`,
            params
        );
        return latestResult.rows;
    }

    // 2. Fallback: Aggregate readings into longer chart intervals
    const fallbackResult = await pool.query(
        `WITH mapped_readings AS (
            SELECT
                r.received_at,
                r.kw1, r.kw2, r.kw3, r.kw_3ph,
                r.kva1, r.kva2, r.kva3, r.kva_3ph,
                r.kvar1, r.kvar2, r.kvar3, r.kvar_3ph,
                r.vl1, r.vl2, r.vl3,
                r.vl12, r.vl23, r.vl31,
                r.il1, r.il2, r.il3,
                r.pf1, r.pf2, r.pf3,
                r.hz, r.import_kwhr
            FROM meter_data_realtime r
            LEFT JOIN realtime_meter_map rmm
                ON rmm.realtime_site_id = r.site_id
               AND rmm.realtime_address_id = r.address_id
               AND rmm.is_active = true
               AND (rmm.channel IS NULL OR rmm.channel = r.channel)
            LEFT JOIN meter m_fallback
                ON (m_fallback.site_el::text = r.channel OR (m_fallback.site_el::text = r.site_id::text AND m_fallback.address::text = r.address_id::text))
               AND rmm.id IS NULL
            WHERE r.received_at >= NOW() - ($1 || ' minutes')::interval
              AND COALESCE(rmm.meter_id, m_fallback.meter_id) = $2
        )
        SELECT
            to_char((to_timestamp(floor(extract(epoch from mr.received_at) / ${fallbackBucketSeconds}) * ${fallbackBucketSeconds})) AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD"T"HH24:MI:SS') AS t,
            to_char((to_timestamp(floor(extract(epoch from mr.received_at) / ${fallbackBucketSeconds}) * ${fallbackBucketSeconds})) AT TIME ZONE 'Asia/Bangkok', 'HH24:MI') AS time,
            to_char((to_timestamp(floor(extract(epoch from mr.received_at) / ${fallbackBucketSeconds}) * ${fallbackBucketSeconds})) AT TIME ZONE 'Asia/Bangkok', 'DD/MM HH24:MI') AS full_time,
            ROUND(AVG(mr.kw_3ph)::numeric, 2)::float AS kw_3ph,
            ROUND(AVG(mr.kw1)::numeric, 2)::float AS kw1,
            ROUND(AVG(mr.kw2)::numeric, 2)::float AS kw2,
            ROUND(AVG(mr.kw3)::numeric, 2)::float AS kw3,
            ROUND(AVG(mr.kva_3ph)::numeric, 2)::float AS kva_3ph,
            ROUND(AVG(mr.kva1)::numeric, 2)::float AS kva1,
            ROUND(AVG(mr.kva2)::numeric, 2)::float AS kva2,
            ROUND(AVG(mr.kva3)::numeric, 2)::float AS kva3,
            ROUND(AVG(mr.kvar_3ph)::numeric, 2)::float AS kvar_3ph,
            ROUND(AVG(mr.kvar1)::numeric, 2)::float AS kvar1,
            ROUND(AVG(mr.kvar2)::numeric, 2)::float AS kvar2,
            ROUND(AVG(mr.kvar3)::numeric, 2)::float AS kvar3,
            ROUND(AVG(mr.vl1)::numeric, 1)::float AS vl1,
            ROUND(AVG(mr.vl2)::numeric, 1)::float AS vl2,
            ROUND(AVG(mr.vl3)::numeric, 1)::float AS vl3,
            ROUND(AVG((mr.vl1 + mr.vl2 + mr.vl3) / 3.0)::numeric, 1)::float AS avg_voltage,
            ROUND(AVG(mr.vl12)::numeric, 1)::float AS vl12,
            ROUND(AVG(mr.vl23)::numeric, 1)::float AS vl23,
            ROUND(AVG(mr.vl31)::numeric, 1)::float AS vl31,
            ROUND(AVG(mr.il1)::numeric, 2)::float AS il1,
            ROUND(AVG(mr.il2)::numeric, 2)::float AS il2,
            ROUND(AVG(mr.il3)::numeric, 2)::float AS il3,
            ROUND(AVG((mr.il1 + mr.il2 + mr.il3) / 3.0)::numeric, 2)::float AS avg_current,
            ROUND(AVG(mr.pf1)::numeric, 3)::float AS pf1,
            ROUND(AVG(mr.pf2)::numeric, 3)::float AS pf2,
            ROUND(AVG(mr.pf3)::numeric, 3)::float AS pf3,
            ROUND(AVG((mr.pf1 + mr.pf2 + mr.pf3) / 3.0)::numeric, 3)::float AS avg_pf,
            ROUND(AVG(mr.hz)::numeric, 2)::float AS hz,
            ROUND(MAX(mr.import_kwhr)::numeric, 1)::float AS import_kwhr,
            COUNT(*)::int AS readings
        FROM mapped_readings mr
        GROUP BY to_timestamp(floor(extract(epoch from mr.received_at) / ${fallbackBucketSeconds}) * ${fallbackBucketSeconds})
        ORDER BY t ASC`,
        params
    );

    return fallbackResult.rows;
};

