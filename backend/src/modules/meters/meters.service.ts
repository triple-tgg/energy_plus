import { query, getClient } from '../../config/database';
import { parsePagination } from '../../utils/pagination';
import { parseSiteIds } from '../../utils/siteFilter';
import { AppError } from '../../middleware/errorHandler';
import { syncMeterSubscriptions, toMeterKey } from '../redis-pubsub/redisPubsub.service';
import { licenseService } from '../license/license.service';

const refreshMeterSubscriptions = async (): Promise<void> => {
    try {
        await syncMeterSubscriptions();
    } catch (error: any) {
        // The meter write has already succeeded. Periodic reconciliation will retry.
        console.error('❌ Failed to refresh Redis meter subscriptions:', error.message);
    }
};

const buildRealtimeChannel = (project: string, siteEl: number, loopNo: number | null | undefined): string => {
    const projectKey = String(project || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '');
    const loopKey = loopNo || 1;
    return `${projectKey || 'project'}_${siteEl}_${loopKey}`;
};

/**
 * Normalize the (Site EL) value of a meter.
 * The import template may contain the full Redis channel incl. datatype ("5001_1_PM3-THD"), but
 * meter.site_el must hold the base channel ("5001_1") because realtime readers join
 * `meter.site_el = meter_data_realtime.channel`. The datatype is kept separately (redis_datatype).
 *   "5001_1_PM3-THD" → { siteEl: "5001_1", datatype: "PM3-THD", address: "1" }
 *   "5001_1"         → { siteEl: "5001_1", datatype: null,      address: "1" }
 *   "1000"           → { siteEl: "1000",   datatype: null,      address: null } (address from its own column)
 */
export const normalizeSiteEl = (value: unknown): { siteEl: string | null; datatype: string | null; address: string | null } => {
    const raw = value === null || value === undefined ? '' : String(value).trim();
    if (!raw) return { siteEl: null, datatype: null, address: null };
    const m = /^(\d+)_(\d+)(?:_([A-Za-z][\w-]*))?$/.exec(raw);
    if (m) return { siteEl: `${m[1]}_${m[2]}`, datatype: m[3] ? m[3].toUpperCase() : null, address: m[2] };
    return { siteEl: raw, datatype: null, address: null };
};

const optText = (value: unknown, max: number): string | null => {
    if (value === null || value === undefined) return null;
    const s = String(value).trim();
    return s ? s.slice(0, max) : null;
};

const optNumber = (value: unknown): number | null => {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
};

export class MetersService {
    async getMeters(queryParams: any) {
        // Limit is dynamically capped by the active License quota
        const maxLicenseMeters = await licenseService.getMaxMeters();
        let { page, limit, offset } = parsePagination(queryParams, 10, maxLicenseMeters);

        if (queryParams.all === true || queryParams.all === 'true' || queryParams.limit === 'all' || queryParams.limit === '-1') {
            limit = maxLicenseMeters;
            offset = 0;
            page = 1;
        }
        const { siteId, buildingId, zoneId, meterTypeId, meterSubTypeId, subTypeId, search } = queryParams;
        let whereClause = 'WHERE 1=1';
        const params: any[] = [];

        const siteIds = parseSiteIds(siteId);
        if (siteIds) { params.push(siteIds); whereClause += ` AND m.site_id = ANY($${params.length}::int[])`; }
        if (buildingId) { params.push(parseInt(buildingId)); whereClause += ` AND m.building_id = $${params.length}`; }
        if (zoneId) { params.push(parseInt(zoneId)); whereClause += ` AND m.zone_id = $${params.length}`; }
        if (meterTypeId) { params.push(parseInt(meterTypeId)); whereClause += ` AND m.meter_type_id = $${params.length}`; }
        const effectiveSubTypeId = meterSubTypeId || subTypeId;
        if (effectiveSubTypeId) { params.push(parseInt(effectiveSubTypeId)); whereClause += ` AND m.meter_sub_type_id = $${params.length}`; }
        if (search) { params.push(`%${search}%`); whereClause += ` AND (m.meter_name ILIKE $${params.length} OR m.meter_code ILIKE $${params.length})`; }
        if (queryParams.activeOnly === true || queryParams.activeOnly === 'true') {
            whereClause += ' AND m.is_active = true';
        }

        const countResult = await query(`SELECT COUNT(*) FROM meter m ${whereClause}`, params);
        const total = parseInt(countResult.rows[0].count);

        params.push(limit, offset);
        const result = await query(
            `SELECT m.*, mb.meter_brand_name, mb.model_name, mt.meter_type_name, mt.icon_name,
              mst.sub_type_name, mst.meter_sub_type_id AS sub_type_id,
              s.site_name, s.site_name_th, s.site_name_en,
              b.building_name, b.building_name_th, b.building_name_en, z.zone_name,
              lp.port_no AS loop_no
       FROM meter m
       LEFT JOIN meter_brand mb ON m.meter_brand_id = mb.meter_brand_id
       LEFT JOIN meter_type mt ON m.meter_type_id = mt.meter_type_id
       LEFT JOIN meter_sub_type mst ON m.meter_sub_type_id = mst.meter_sub_type_id
       LEFT JOIN sites s ON m.site_id = s.site_id
       LEFT JOIN buildings b ON m.building_id = b.building_id
       LEFT JOIN zones z ON m.zone_id = z.zone_id
       LEFT JOIN loop lp ON m.loop_id = lp.loop_id
       ${whereClause}
       ORDER BY m.meter_id DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params
        );
        return { data: result.rows, total, page, limit, licenseQuota: maxLicenseMeters };
    }

    async getMeterById(meterId: number) {
        const result = await query(
            `SELECT m.*, mb.meter_brand_name, mt.meter_type_name, mt.icon_name,
              mst.sub_type_name, mst.meter_sub_type_id AS sub_type_id,
              s.site_name, s.site_name_th, s.site_name_en,
              b.building_name, b.building_name_th, b.building_name_en, z.zone_name
       FROM meter m
       LEFT JOIN meter_brand mb ON m.meter_brand_id = mb.meter_brand_id
       LEFT JOIN meter_type mt ON m.meter_type_id = mt.meter_type_id
       LEFT JOIN meter_sub_type mst ON m.meter_sub_type_id = mst.meter_sub_type_id
       LEFT JOIN sites s ON m.site_id = s.site_id
       LEFT JOIN buildings b ON m.building_id = b.building_id
       LEFT JOIN zones z ON m.zone_id = z.zone_id
       WHERE m.meter_id = $1`, [meterId]
        );
        if (result.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Meter not found');
        return result.rows[0];
    }

    async createMeter(data: any) {
        // Enforce cryptographic license meter quota (every meter counts, active or not)
        const quota = await licenseService.checkMeterQuota(1);
        if (!quota.allowed) {
            throw new AppError(
                403,
                'LICENSE_LIMIT_EXCEEDED',
                `ไม่สามารถเพิ่มมิเตอร์ได้ เนื่องจากครบโควตา License แล้ว (${quota.current}/${quota.max} ตัว) กรุณาอัปเกรด License Key เพื่อเพิ่มจำนวนมิเตอร์`
            );
        }

        const el = normalizeSiteEl(data.siteEl);
        const leaseNumberVal = optText(data.leaseNumber !== undefined ? data.leaseNumber : data.lease_number, 100);
        const vrNumberVal = optText(data.vrNumber !== undefined ? data.vrNumber : data.vr_number, 150);
        const result = await query(
            `INSERT INTO meter (meter_code, meter_name, address, meter_brand_id, meter_type_id, meter_sub_type_id, loop_id,
       site_id, building_id, zone_id, is_active, ip_address, port_number, room_code, room_name,
       phase, circuit, floor, status, parent_meter_id, site_el, created_by, created_on,
       redis_datatype, multiply, external_meter_id, ip_converter, lease_number, vr_number)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,NOW(),$23,COALESCE($24,1),$25,$26,$27,$28) RETURNING *`,
            [data.meterCode, data.meterName, data.address || el.address, data.meterBrandId, data.meterTypeId, data.meterSubTypeId || null, data.loopId,
            data.siteId, data.buildingId, data.zoneId, data.isActive ?? true, data.ipAddress, data.portNumber,
            data.roomCode, data.roomName, data.phase, data.circuit, data.floor,
            data.status || 'Manual', data.parentMeterId || null, el.siteEl, data.createdBy,
            el.datatype, optNumber(data.multiply), optText(data.externalMeterId, 50), optText(data.ipConverter, 255),
            leaseNumberVal, vrNumberVal]
        );
        await refreshMeterSubscriptions();
        return result.rows[0];
    }

    async updateMeter(meterId: number, data: any) {
        // No quota check here: an existing meter already consumes quota whether active or not

        const el = normalizeSiteEl(data.siteEl);
        const leaseNumberProvided = data.leaseNumber !== undefined || data.lease_number !== undefined;
        const leaseNumberVal = optText(data.leaseNumber !== undefined ? data.leaseNumber : data.lease_number, 100);

        const vrNumberProvided = data.vrNumber !== undefined || data.vr_number !== undefined;
        const vrNumberVal = optText(data.vrNumber !== undefined ? data.vrNumber : data.vr_number, 150);

        const result = await query(
            `UPDATE meter SET meter_code=$1, meter_name=$2, address=$3, meter_brand_id=$4, meter_type_id=$5,
       meter_sub_type_id=$6, loop_id=$7, site_id=$8, building_id=$9, zone_id=$10, is_active=$11, ip_address=$12,
       port_number=$13, room_code=$14, room_name=$15, phase=$16, circuit=$17,
       floor=$18, status=$19, parent_meter_id=$20, last_modified_by=$21,
       site_el=COALESCE($22, site_el),
       redis_datatype=CASE WHEN $22::text IS NULL THEN redis_datatype ELSE $24 END,
       multiply=COALESCE($25, multiply), external_meter_id=COALESCE($26, external_meter_id),
       ip_converter=COALESCE($27, ip_converter),
       lease_number=CASE WHEN $28::boolean THEN $29 ELSE lease_number END,
       vr_number=CASE WHEN $30::boolean THEN $31 ELSE vr_number END,
       last_modified_on=NOW()
       WHERE meter_id=$23 RETURNING *`,
            [data.meterCode, data.meterName, data.address, data.meterBrandId, data.meterTypeId,
            data.meterSubTypeId || null, data.loopId,
            data.siteId, data.buildingId, data.zoneId, data.isActive, data.ipAddress, data.portNumber,
            data.roomCode, data.roomName, data.phase, data.circuit,
            data.floor, data.status || 'Manual', data.parentMeterId || null, data.modifiedBy,
            el.siteEl, meterId, el.datatype,
            optNumber(data.multiply), optText(data.externalMeterId, 50), optText(data.ipConverter, 255),
            leaseNumberProvided, leaseNumberVal,
            vrNumberProvided, vrNumberVal]
        );
        if (result.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Meter not found');
        await refreshMeterSubscriptions();
        return result.rows[0];
    }

    async deleteMeter(meterId: number) {
        const client = await getClient();
        let deletedMeter: { meter_id: number };
        try {
            await client.query('BEGIN');
            const existing = await client.query('SELECT meter_id FROM meter WHERE meter_id = $1 FOR UPDATE', [meterId]);
            if (existing.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Meter not found');

            // Resolve the actual foreign keys so this also works on installations with
            // optional tables. Keep history, but remove meter-specific configuration.
            const references = await client.query<{
                schema_name: string;
                table_name: string;
                column_name: string;
                not_null: boolean;
            }>(`
                SELECT n.nspname AS schema_name, t.relname AS table_name,
                       a.attname AS column_name, a.attnotnull AS not_null
                FROM pg_constraint fk
                JOIN pg_class t ON t.oid = fk.conrelid
                JOIN pg_namespace n ON n.oid = t.relnamespace
                JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = fk.conkey[1]
                WHERE fk.contype = 'f' AND fk.confrelid = 'meter'::regclass
                  AND array_length(fk.conkey, 1) = 1
            `);
            const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
            const tableName = (schema: string, table: string) => `${quote(schema)}.${quote(table)}`;
            const hasTable = (name: string) => references.rows.some((ref) => ref.table_name === name);

            if (hasTable('alarm_config') && hasTable('alarm_log')) {
                // Alarm history must not retain a reference to a configuration we remove.
                await client.query(`
                    UPDATE alarm_log SET alarm_config_id = NULL
                    WHERE alarm_config_id IN (
                        SELECT alarm_config_id FROM alarm_config WHERE meter_id = $1
                    )
                `, [meterId]);
            }

            const configurationTables = new Set([
                'alarm_config', 'alarm_group_mapping', 'demand_meter_config',
                'saving_meter_config', 'realtime_meter_map', 'layout_points',
            ]);
            for (const ref of references.rows) {
                const table = tableName(ref.schema_name, ref.table_name);
                const column = quote(ref.column_name);
                if (configurationTables.has(ref.table_name)) {
                    await client.query(`DELETE FROM ${table} WHERE ${column} = $1`, [meterId]);
                } else if (!ref.not_null) {
                    await client.query(`UPDATE ${table} SET ${column} = NULL WHERE ${column} = $1`, [meterId]);
                } else {
                    throw new AppError(409, 'METER_IN_USE', `Meter is still used by ${ref.table_name}`);
                }
            }

            const result = await client.query('DELETE FROM meter WHERE meter_id = $1 RETURNING meter_id', [meterId]);
            deletedMeter = result.rows[0];
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        await refreshMeterSubscriptions();
        return deletedMeter;
    }

    // Brands
    async getBrands(queryParams: any) {
        const { page, limit, offset } = parsePagination(queryParams);
        const search = typeof queryParams.search === 'string' ? queryParams.search.trim() : '';
        let whereClause = 'WHERE 1=1';
        const params: any[] = [];
        if (search) {
            params.push(`%${search}%`);
            const p = `$${params.length}`;
            whereClause += ` AND (meter_brand_name ILIKE ${p} OR COALESCE(model_name, '') ILIKE ${p} OR COALESCE(notes, '') ILIKE ${p})`;
        }
        const countResult = await query(`SELECT COUNT(*) FROM meter_brand ${whereClause}`, params);
        const total = parseInt(countResult.rows[0].count);
        params.push(limit, offset);
        const result = await query(
            `SELECT * FROM meter_brand ${whereClause} ORDER BY meter_brand_id LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params
        );
        return { data: result.rows, total, page, limit };
    }
    async createBrand(data: any) {
        const result = await query(
            `INSERT INTO meter_brand (meter_brand_name, model_name, notes, is_active, created_by, created_on)
       VALUES ($1,$2,$3,$4,$5,NOW()) RETURNING *`,
            [data.meterBrandName, data.modelName, data.notes, true, data.createdBy]
        );
        return result.rows[0];
    }
    async updateBrand(id: number, data: any) {
        const result = await query(
            `UPDATE meter_brand SET meter_brand_name=$1, model_name=$2, notes=$3, is_active=$4,
       last_modified_by=$5, last_modified_on=NOW() WHERE meter_brand_id=$6 RETURNING *`,
            [data.meterBrandName, data.modelName, data.notes, data.isActive, data.modifiedBy, id]
        );
        if (result.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Model not found');
        return result.rows[0];
    }
    async deleteBrand(id: number) {
        const result = await query(`DELETE FROM meter_brand WHERE meter_brand_id=$1 RETURNING meter_brand_id`, [id]);
        if (result.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Model not found');
        return result.rows[0];
    }

    // Types — returns types with nested sub types
    async getTypes(queryParams: any) {
        const { page, limit, offset } = parsePagination(queryParams);
        const activeOnly = queryParams.activeOnly === true || queryParams.activeOnly === 'true';
        const search = typeof queryParams.search === 'string' ? queryParams.search.trim() : '';
        // Exclude legacy MDB, DB, ELE, PFC, KWH rows that have been migrated to Sub Types of Power (meter_type_id = 1)
        let whereClause = `WHERE NOT (mt.meter_type_id <> 1 AND UPPER(TRIM(mt.meter_type_name)) IN ('MDB', 'DB', 'ELE', 'PFC', 'KWH'))`;
        const params: any[] = [];
        if (activeOnly) whereClause += ' AND mt.is_active = true';
        if (search) {
            params.push(`%${search}%`);
            const p = `$${params.length}`;
            whereClause += ` AND (mt.meter_type_name ILIKE ${p} OR EXISTS (
                SELECT 1 FROM meter_sub_type mst
                WHERE mst.meter_type_id = mt.meter_type_id AND mst.is_active = true AND mst.sub_type_name ILIKE ${p}))`;
        }
        const countResult = await query(`SELECT COUNT(*) FROM meter_type mt ${whereClause}`, params);
        const total = parseInt(countResult.rows[0].count);
        params.push(limit, offset);
        const typesResult = await query(
            `SELECT * FROM meter_type mt ${whereClause} ORDER BY mt.meter_type_id LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params
        );
        // Fetch sub types for each type
        const subTypesResult = await query(
            `SELECT * FROM meter_sub_type WHERE is_active = true ORDER BY sort_order, meter_sub_type_id`
        );
        const subTypesByType: Record<number, any[]> = {};
        subTypesResult.rows.forEach((st: any) => {
            if (!subTypesByType[st.meter_type_id]) subTypesByType[st.meter_type_id] = [];
            subTypesByType[st.meter_type_id].push(st);
        });
        const data = typesResult.rows.map((t: any) => ({
            ...t,
            sub_types: subTypesByType[t.meter_type_id] || [],
        }));
        return { data, total, page, limit };
    }
    async createType(data: any) {
        const result = await query(
            `INSERT INTO meter_type (meter_type_name, icon_name, is_active, created_by, created_on)
       VALUES ($1,$2,$3,$4,NOW()) RETURNING *`,
            [data.meterTypeName, data.iconName || null, data.isActive !== false, data.createdBy || null]
        );
        return result.rows[0];
    }
    async updateType(id: number, data: any) {
        const result = await query(
            `UPDATE meter_type SET meter_type_name=$1, icon_name=$2, is_active=$3,
       last_modified_by=$4, last_modified_on=NOW() WHERE meter_type_id=$5 RETURNING *`,
            [data.meterTypeName, data.iconName || null, data.isActive, data.modifiedBy || null, id]
        );
        if (result.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Type not found');
        return result.rows[0];
    }
    async deleteType(id: number) {
        const result = await query(`DELETE FROM meter_type WHERE meter_type_id=$1 RETURNING meter_type_id`, [id]);
        if (result.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Type not found');
        return result.rows[0];
    }

    // Sub Types
    async getSubTypes(queryParams: any) {
        const { page, limit, offset } = parsePagination(queryParams);
        const { meterTypeId } = queryParams;
        const search = typeof queryParams.search === 'string' ? queryParams.search.trim() : '';
        const params: any[] = [];
        let whereClause = 'WHERE 1=1';
        if (meterTypeId) { params.push(parseInt(meterTypeId)); whereClause += ` AND mst.meter_type_id = $${params.length}`; }
        if (search) {
            params.push(`%${search}%`);
            const p = `$${params.length}`;
            whereClause += ` AND (mst.sub_type_name ILIKE ${p} OR COALESCE(mt.meter_type_name, '') ILIKE ${p})`;
        }
        const countResult = await query(
            `SELECT COUNT(*) FROM meter_sub_type mst
       LEFT JOIN meter_type mt ON mst.meter_type_id = mt.meter_type_id
       ${whereClause}`,
            params
        );
        const total = parseInt(countResult.rows[0].count);
        params.push(limit, offset);
        const result = await query(
            `SELECT mst.*, mt.meter_type_name FROM meter_sub_type mst
       LEFT JOIN meter_type mt ON mst.meter_type_id = mt.meter_type_id
       ${whereClause}
       ORDER BY mst.meter_type_id, mst.sort_order, mst.meter_sub_type_id
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params
        );
        return { data: result.rows, total, page, limit };
    }
    async createSubType(data: any) {
        const result = await query(
            `INSERT INTO meter_sub_type (meter_type_id, sub_type_name, is_active, created_on)
       VALUES ($1,$2,$3,NOW()) RETURNING *`,
            [data.meterTypeId, data.subTypeName, data.isActive !== false]
        );
        return result.rows[0];
    }
    async updateSubType(id: number, data: any) {
        const result = await query(
            `UPDATE meter_sub_type SET meter_type_id=$1, sub_type_name=$2, is_active=$3
       WHERE meter_sub_type_id=$4 RETURNING *`,
            [data.meterTypeId, data.subTypeName, data.isActive, id]
        );
        if (result.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Sub type not found');
        return result.rows[0];
    }
    async deleteSubType(id: number) {
        const result = await query(`DELETE FROM meter_sub_type WHERE meter_sub_type_id=$1 RETURNING meter_sub_type_id`, [id]);
        if (result.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Sub type not found');
        return result.rows[0];
    }

    // Loops
    async getLoops(queryParams: any) {
        const { page, limit, offset } = parsePagination(queryParams);
        const search = typeof queryParams.search === 'string' ? queryParams.search.trim() : '';
        let whereClause = 'WHERE 1=1';
        const params: any[] = [];
        if (search) {
            params.push(`%${search}%`);
            const p = `$${params.length}`;
            whereClause += ` AND (port_no::text ILIKE ${p} OR baudrate::text ILIKE ${p} OR parity::text ILIKE ${p} OR COALESCE(remark, '') ILIKE ${p})`;
        }
        const countResult = await query(`SELECT COUNT(*) FROM loop ${whereClause}`, params);
        const total = parseInt(countResult.rows[0].count);
        params.push(limit, offset);
        const result = await query(
            `SELECT * FROM loop ${whereClause} ORDER BY loop_id LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params
        );
        return { data: result.rows, total, page, limit };
    }
    async createLoop(data: any) {
        const result = await query(
            `INSERT INTO loop (port_no, baudrate, stopbit, parity, databit, is_active, remark)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
            [data.portNo, data.baudrate, data.stopbit, data.parity, data.databit, true, data.remark]
        );
        return result.rows[0];
    }
    async updateLoop(id: number, data: any) {
        const result = await query(
            `UPDATE loop SET port_no=$1, baudrate=$2, stopbit=$3, parity=$4, databit=$5,
       is_active=$6, remark=$7 WHERE loop_id=$8 RETURNING *`,
            [data.portNo, data.baudrate, data.stopbit, data.parity, data.databit, data.isActive, data.remark, id]
        );
        if (result.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Loop not found');
        return result.rows[0];
    }
    async deleteLoop(id: number) {
        const result = await query(`DELETE FROM loop WHERE loop_id=$1 RETURNING loop_id`, [id]);
        if (result.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Loop not found');
        return result.rows[0];
    }

    // Energy Values
    async getEnergyValues() {
        const result = await query(`SELECT * FROM energy_value ORDER BY energy_value_id`);
        return result.rows;
    }

    // ==========================================
    // IMPORT from Excel — auto-create master data
    // ==========================================
    async importMeters(meters: any[], createdBy: string) {
        const client = await getClient();
        const results = {
            imported: 0,
            updated: 0,
            skipped: 0,
            errors: [] as { row: number; message: string }[],
            createdMasterData: {
                sites: [] as string[],
                buildings: [] as string[],
                zones: [] as string[],
                meterTypes: [] as string[],
                meterBrands: [] as string[],
                loops: [] as number[],
            },
        };

        try {
            await client.query('BEGIN');

            // Ensure phase, circuit, floor, meter_group, max_kwh, subaddress, converter columns exist
            await client.query(`ALTER TABLE meter ADD COLUMN IF NOT EXISTS phase VARCHAR(20)`);
            await client.query(`ALTER TABLE meter ADD COLUMN IF NOT EXISTS circuit VARCHAR(100)`);
            await client.query(`ALTER TABLE meter ADD COLUMN IF NOT EXISTS floor INTEGER`);
            await client.query(`ALTER TABLE meter ADD COLUMN IF NOT EXISTS meter_group VARCHAR(100)`);
            await client.query(`ALTER TABLE meter ADD COLUMN IF NOT EXISTS max_kwh DECIMAL(18,2)`);
            await client.query(`ALTER TABLE meter ADD COLUMN IF NOT EXISTS subaddress INTEGER`);
            await client.query(`ALTER TABLE meter ADD COLUMN IF NOT EXISTS converter VARCHAR(100)`);
            await client.query(`ALTER TABLE meter ADD COLUMN IF NOT EXISTS site VARCHAR(200)`);
            await client.query(`ALTER TABLE meter ADD COLUMN IF NOT EXISTS site_el VARCHAR(50)`);
            // Migrate existing INTEGER site_el to VARCHAR if needed
            await client.query(`ALTER TABLE meter ALTER COLUMN site_el TYPE VARCHAR(50) USING site_el::VARCHAR`);
            await client.query(`ALTER TABLE meter ADD COLUMN IF NOT EXISTS last_modified_by VARCHAR(100)`);

            // Cache for lookups — keyed by name, value is DB id
            const siteCache = new Map<string, number>();
            const buildingCache = new Map<string, number>();
            const zoneCache = new Map<string, number>();
            const meterTypeCache = new Map<string, number>();
            const meterBrandCache = new Map<string, number>();
            const loopCache = new Map<number, number>();

            // Pre-load existing lookups
            const existingSites = await client.query(`SELECT site_id, site_name FROM sites`);
            existingSites.rows.forEach((r: any) => siteCache.set(r.site_name, r.site_id));

            const existingBuildings = await client.query(`SELECT building_id, building_name, site_id FROM buildings`);
            existingBuildings.rows.forEach((r: any) => buildingCache.set(`${r.site_id || ''}_${r.building_name}`, r.building_id));

            const existingZones = await client.query(`SELECT zone_id, zone_name, building_id FROM zones`);
            existingZones.rows.forEach((r: any) => zoneCache.set(`${r.building_id || ''}_${r.zone_name}`, r.zone_id));

            const existingTypes = await client.query(`SELECT meter_type_id, meter_type_name FROM meter_type`);
            existingTypes.rows.forEach((r: any) => meterTypeCache.set(r.meter_type_name, r.meter_type_id));

            const existingBrands = await client.query(`SELECT meter_brand_id, meter_brand_name, model_name FROM meter_brand`);
            existingBrands.rows.forEach((r: any) => {
                if (r.model_name) meterBrandCache.set(r.model_name, r.meter_brand_id);
                if (r.meter_brand_name) meterBrandCache.set(r.meter_brand_name, r.meter_brand_id);
            });

            const existingLoops = await client.query(`SELECT loop_id, port_no FROM loop`);
            existingLoops.rows.forEach((r: any) => loopCache.set(r.port_no, r.loop_id));

            // Helper: get or create site
            const getOrCreateSite = async (siteName: string): Promise<number | null> => {
                if (!siteName) return null;
                const trimmed = siteName.trim();
                if (siteCache.has(trimmed)) return siteCache.get(trimmed)!;
                const res = await client.query(
                    `INSERT INTO sites (site_name, created_by) VALUES ($1, $2) RETURNING site_id`,
                    [trimmed, createdBy]
                );
                const id = res.rows[0].site_id;
                siteCache.set(trimmed, id);
                results.createdMasterData.sites.push(trimmed);
                return id;
            };

            // Helper: get or create building (linked to site)
            const getOrCreateBuilding = async (buildingName: string, siteId: number | null): Promise<number | null> => {
                if (!buildingName) return null;
                const trimmed = buildingName.trim();
                const cacheKey = `${siteId || ''}_${trimmed}`;
                if (buildingCache.has(cacheKey)) return buildingCache.get(cacheKey)!;
                const res = await client.query(
                    `INSERT INTO buildings (building_name, site_id, created_by) VALUES ($1, $2, $3) RETURNING building_id`,
                    [trimmed, siteId, createdBy]
                );
                const id = res.rows[0].building_id;
                buildingCache.set(cacheKey, id);
                results.createdMasterData.buildings.push(trimmed);
                return id;
            };

            // Helper: get or create zone (linked to building)
            const getOrCreateZone = async (zoneName: string, buildingId: number | null): Promise<number | null> => {
                if (!zoneName) return null;
                const trimmed = zoneName.trim();
                const cacheKey = `${buildingId || ''}_${trimmed}`;
                if (zoneCache.has(cacheKey)) return zoneCache.get(cacheKey)!;
                const res = await client.query(
                    `INSERT INTO zones (zone_name, building_id) VALUES ($1, $2) RETURNING zone_id`,
                    [trimmed, buildingId]
                );
                const id = res.rows[0].zone_id;
                zoneCache.set(cacheKey, id);
                results.createdMasterData.zones.push(zoneName);
                return id;
            };

            // Helper: get or create meter type
            const POWER_SUBTYPE_NAMES = new Set(['MDB', 'DB', 'ELE', 'KWH', 'PFC', 'CHILLER', 'AIR', 'SOLAR', 'SOL', 'LIGHTING', 'PLUG', 'LIFT']);
            const meterSubTypeCache = new Map<string, number>();
            const existingSubTypes = await client.query(`SELECT meter_sub_type_id, meter_type_id, sub_type_name FROM meter_sub_type`);
            existingSubTypes.rows.forEach((r: any) => {
                meterSubTypeCache.set(`${r.meter_type_id}_${String(r.sub_type_name || '').trim().toUpperCase()}`, r.meter_sub_type_id);
            });

            /** Existing sub type id of `parentTypeId` named `name` (case-insensitive), without creating one. */
            const findExistingSubType = (parentTypeId: number, name: string): number | null => {
                let normalized = String(name || '').trim().toUpperCase();
                if (!parentTypeId || !normalized) return null;
                if (normalized === 'SOL') normalized = 'SOLAR';
                return meterSubTypeCache.get(`${parentTypeId}_${normalized}`) ?? null;
            };

            const getOrCreateMeterSubType = async (parentTypeId: number, subTypeName: string): Promise<number | null> => {
                if (!parentTypeId || !subTypeName) return null;
                let normalized = subTypeName.trim().toUpperCase();
                if (normalized === 'SOL') normalized = 'SOLAR';
                const cacheKey = `${parentTypeId}_${normalized}`;
                if (meterSubTypeCache.has(cacheKey)) return meterSubTypeCache.get(cacheKey)!;
                const existing = await client.query(
                    `SELECT meter_sub_type_id FROM meter_sub_type WHERE meter_type_id = $1 AND LOWER(sub_type_name) = LOWER($2) LIMIT 1`,
                    [parentTypeId, normalized]
                );
                if (existing.rows.length > 0) {
                    const id = existing.rows[0].meter_sub_type_id;
                    meterSubTypeCache.set(cacheKey, id);
                    return id;
                }
                const res = await client.query(
                    `INSERT INTO meter_sub_type (meter_type_id, sub_type_name, is_active) VALUES ($1, $2, true) RETURNING meter_sub_type_id`,
                    [parentTypeId, normalized]
                );
                const id = res.rows[0].meter_sub_type_id;
                meterSubTypeCache.set(cacheKey, id);
                return id;
            };

            const getOrCreateMeterType = async (typeName: string): Promise<number | null> => {
                if (!typeName) return null;
                const trimmed = typeName.trim();
                const upper = trimmed.toUpperCase();
                // Map common Power & Water aliases to standard parent types
                if (POWER_SUBTYPE_NAMES.has(upper) || upper === 'POWER' || upper === 'POW') {
                    const powerType = await client.query(`SELECT meter_type_id FROM meter_type WHERE meter_type_id = 1 OR LOWER(meter_type_name) = 'power' ORDER BY meter_type_id LIMIT 1`);
                    if (powerType.rows.length > 0) {
                        const id = powerType.rows[0].meter_type_id;
                        meterTypeCache.set(trimmed, id);
                        return id;
                    }
                }
                if (upper === 'WAT' || upper === 'WATER') {
                    const waterType = await client.query(`SELECT meter_type_id FROM meter_type WHERE meter_type_id = 2 OR LOWER(meter_type_name) = 'water' ORDER BY meter_type_id LIMIT 1`);
                    if (waterType.rows.length > 0) {
                        const id = waterType.rows[0].meter_type_id;
                        meterTypeCache.set(trimmed, id);
                        return id;
                    }
                }
                if (meterTypeCache.has(trimmed)) return meterTypeCache.get(trimmed)!;
                // Try to find existing first (case-insensitive)
                const existing = await client.query(
                    `SELECT meter_type_id FROM meter_type WHERE LOWER(meter_type_name) = LOWER($1) LIMIT 1`,
                    [trimmed]
                );
                if (existing.rows.length > 0) {
                    const id = existing.rows[0].meter_type_id;
                    meterTypeCache.set(trimmed, id);
                    return id;
                }
                const res = await client.query(
                    `INSERT INTO meter_type (meter_type_name, is_active) VALUES ($1, true) RETURNING meter_type_id`,
                    [trimmed]
                );
                const id = res.rows[0].meter_type_id;
                meterTypeCache.set(trimmed, id);
                results.createdMasterData.meterTypes.push(trimmed);
                return id;
            };

            // Helper: get or create meter brand & model
            const getOrCreateMeterBrand = async (brandName: string, modelName: string): Promise<number | null> => {
                const bName = (brandName || '').trim();
                const mName = (modelName || '').trim();
                const lookupKey = mName || bName;
                if (!lookupKey) return null;

                if (meterBrandCache.has(lookupKey)) return meterBrandCache.get(lookupKey)!;

                const brandToInsert = bName || mName || 'Generic';
                const modelToInsert = mName || bName || 'Standard';

                const res = await client.query(
                    `INSERT INTO meter_brand (meter_brand_name, model_name, is_active) VALUES ($1, $2, true) RETURNING meter_brand_id`,
                    [brandToInsert, modelToInsert]
                );
                const id = res.rows[0].meter_brand_id;
                if (mName) meterBrandCache.set(mName, id);
                if (bName) meterBrandCache.set(bName, id);
                results.createdMasterData.meterBrands.push(`${brandToInsert} ${modelToInsert}`);
                return id;
            };

            // Helper: get or create loop (by loop number)
            const getOrCreateLoop = async (loopNo: number | null): Promise<number | null> => {
                if (loopNo === null || loopNo === undefined || isNaN(Number(loopNo))) return null;
                const loopNum = Number(loopNo);
                if (loopCache.has(loopNum)) return loopCache.get(loopNum)!;
                const res = await client.query(
                    `INSERT INTO loop (loop_name, port_no, baudrate, is_active) VALUES ($1, $2, 9600, true) RETURNING loop_id`,
                    [`Loop ${loopNum}`, loopNum]
                );
                const id = res.rows[0].loop_id;
                loopCache.set(loopNum, id);
                results.createdMasterData.loops.push(loopNum);
                return id;
            };

            // Derive site name from building name (e.g. "111PMT_Building A" → "111PMT")
            const deriveSiteName = (buildingName: string): string => {
                if (!buildingName) return '';
                const parts = buildingName.split('_');
                return parts.length > 1 ? parts[0] : buildingName;
            };

            // Process each meter row
            for (let i = 0; i < meters.length; i++) {
                const row = meters[i];
                const savepointName = `sp_row_${i}`;
                try {
                    await client.query(`SAVEPOINT ${savepointName}`);
                    // Placeholder rows (only a Site EL / address, no meter identity) → skip
                    const hasIdentity = [row.meterCode, row.meterName, row.roomName, row.roomCode]
                        .some((v) => v !== null && v !== undefined && String(v).trim() !== '');
                    if (!hasIdentity) {
                        results.skipped++;
                        await client.query(`RELEASE SAVEPOINT ${savepointName}`);
                        continue;
                    }
                    // Resolve lookups — auto-create if not found
                    const siteName = String(row.siteName || '').trim() || deriveSiteName(row.building || '') || 'Main Site';
                    const meterSite = siteName;

                    // (Site EL) may be the full Redis channel ("5001_1_PM3-THD"): store the base channel
                    // ("5001_1") as site_el and the datatype in redis_datatype.
                    const el = normalizeSiteEl(row.siteEl);
                    const meterSiteEl: string | null = el.siteEl;
                    const rawSiteEl: string | null = optText(row.siteEl, 100);
                    const derivedAddressFromEl: string | null = el.address;

                    const buildingName = String(row.building || '').trim() || 'Building 1';
                    const zoneName = String(row.zone || '').trim() || 'General Zone';
                    const meterTypeName = String(row.meterType || '').trim() || 'ELE';

                    const siteId = await getOrCreateSite(siteName);
                    const buildingId = await getOrCreateBuilding(buildingName, siteId);
                    const zoneId = await getOrCreateZone(zoneName, buildingId);
                    const meterTypeId = await getOrCreateMeterType(meterTypeName);
                    // Sub type: explicit "Meter Sub Type" column → Meter Type / Meter Group naming an existing
                    // sub type of the resolved type (e.g. "MDB", "PFC", Water "MAIN") → known Power sub type names
                    const explicitSubType = String(row.meterSubType || '').trim();
                    const meterGroupName = String(row.meterGroup || '').trim();
                    const rawSubTypeCandidate = explicitSubType
                        || (meterTypeId && findExistingSubType(meterTypeId, meterTypeName) ? meterTypeName : '')
                        || (meterTypeId && findExistingSubType(meterTypeId, meterGroupName) ? meterGroupName : '')
                        || (POWER_SUBTYPE_NAMES.has(meterTypeName.toUpperCase()) ? meterTypeName : '')
                        || (POWER_SUBTYPE_NAMES.has(meterGroupName.toUpperCase()) ? meterGroupName : '');
                    const meterSubTypeId = (meterTypeId && rawSubTypeCandidate)
                        ? await getOrCreateMeterSubType(meterTypeId, rawSubTypeCandidate)
                        : null;
                    const meterBrandId = await getOrCreateMeterBrand(row.meterName || '', row.meterModel || '');
                    const loopId = await getOrCreateLoop(row.loop);

                    // Address handling (no fake address: rows without Address / Site EL keep NULL)
                    const modbusAddr: string | null = row.address !== null && row.address !== undefined && String(row.address).trim() !== ''
                        ? String(row.address).trim()
                        : derivedAddressFromEl;

                    // Meter Code generation if empty
                    let meterCode = String(row.meterCode || '').trim();
                    if (!meterCode) {
                        if (row.roomCode) {
                            meterCode = String(row.roomCode).trim();
                        } else {
                            meterCode = `${siteName}_M${modbusAddr ?? i + 1}`;
                        }
                    }

                    // Meter Name handling
                    let meterName = String(row.meterName || '').trim();
                    if (!meterName) {
                        meterName = String(row.roomName || '').trim() || String(row.meterModel || '').trim() || `Meter ${modbusAddr ?? i + 1}`;
                    }

                    // Template v2 columns (NULL when the column is absent → existing values are kept on update)
                    const multiply = optNumber(row.multiply);
                    const externalMeterId = optText(row.externalMeterId, 50);
                    const ipConverter = optText(row.ipConverter, 255);
                    const leaseNumber = optText(row.leaseNumber, 100);
                    const vrNumber = optText(row.vrNumber, 150);

                    const ipAddr = row.ipAddress ? String(row.ipAddress).trim() : null;
                    const portNumber = row.portNumber ? Number(row.portNumber) : null;
                    const subAddress = row.subaddress !== null && row.subaddress !== undefined && row.subaddress !== ''
                        ? Number(row.subaddress)
                        : null;
                    const meterGroup = row.meterGroup ? String(row.meterGroup).trim() : null;
                    const maxKwh = row.maxKwh !== null && row.maxKwh !== undefined && row.maxKwh !== ''
                        ? Number(row.maxKwh)
                        : null;
                    const converter = row.converter ? String(row.converter).trim() : null;
                    const status = row.status ? String(row.status).trim() : 'Manual';
                    const phase = row.phase !== null && row.phase !== undefined && row.phase !== ''
                        ? String(row.phase).trim()
                        : null;
                    const circuit = row.circuit ? String(row.circuit).trim() : null;
                    const floor = row.floor !== null && row.floor !== undefined && row.floor !== ''
                        ? Number(row.floor)
                        : null;

                    // Check for existing meter by meter_code within the same site first
                    let existingId: number | null = null;
                    if (meterCode) {
                        const existing = await client.query(
                            `SELECT meter_id FROM meter
                             WHERE meter_code = $1
                               AND (site_id = $2 OR LOWER(TRIM(COALESCE(site, ''))) = LOWER(TRIM($3)))`,
                            [meterCode, siteId, siteName]
                        );
                        if (existing.rows.length > 0) {
                            existingId = existing.rows[0].meter_id;
                        }
                    }

                    // Fallback: check by site_el as unique key WITHIN THE SAME SITE (base "5001_1" or the raw value of older imports)
                    if (!existingId && meterSiteEl) {
                        const existing = await client.query(
                            `SELECT meter_id FROM meter
                             WHERE (site_el::text = $1::text OR site_el::text = $2::text)
                               AND (POSITION('_' IN site_el::text) > 0 OR $3::text IS NULL OR address::text = $3::text)
                               AND (site_id = $4 OR LOWER(TRIM(COALESCE(site, ''))) = LOWER(TRIM($5)))
                             ORDER BY (site_el::text = $1::text) DESC LIMIT 1`,
                            [meterSiteEl, rawSiteEl ?? meterSiteEl, modbusAddr, siteId, siteName]
                        );
                        if (existing.rows.length > 0) {
                            existingId = existing.rows[0].meter_id;
                        }
                    }

                    const isUpdate = Boolean(existingId);
                    let savedMeterId: number | null = existingId;

                    if (existingId) {
                        // UPDATE existing meter
                        await client.query(
                            `UPDATE meter SET
                                meter_code=$1, meter_name=$2, meter_brand_id=$3, meter_type_id=$4, loop_id=$5,
                                site_id=$6, building_id=$7, zone_id=$8, ip_address=$9, port_number=$10,
                                room_code=$11, room_name=$12, phase=$13, circuit=$14, floor=$15,
                                site=$16, site_el=$17, meter_group=$18, max_kwh=$19, subaddress=$20,
                                converter=$21, status=$22, last_modified_by=$23, last_modified_on=NOW(),
                                address=COALESCE($25, address), redis_datatype=$26,
                                multiply=COALESCE($27, multiply), external_meter_id=COALESCE($28, external_meter_id),
                                ip_converter=COALESCE($29, ip_converter),
                                meter_sub_type_id=COALESCE($30, meter_sub_type_id),
                                lease_number=COALESCE($31, lease_number), vr_number=COALESCE($32, vr_number)
                             WHERE meter_id=$24`,
                            [
                                meterCode,
                                meterName,
                                meterBrandId,
                                meterTypeId,
                                loopId,
                                siteId,
                                buildingId,
                                zoneId,
                                ipAddr,
                                portNumber,
                                row.roomCode || null,
                                row.roomName || null,
                                phase,
                                circuit,
                                floor,
                                meterSite,
                                meterSiteEl,
                                meterGroup,
                                maxKwh,
                                subAddress,
                                converter,
                                status,
                                createdBy,
                                existingId,
                                modbusAddr,
                                el.datatype,
                                multiply,
                                externalMeterId,
                                ipConverter,
                                meterSubTypeId,
                                leaseNumber,
                                vrNumber,
                            ]
                        );
                    } else {
                        // INSERT new meter
                        const inserted = await client.query(
                            `INSERT INTO meter (
                                meter_code, meter_name, address, meter_brand_id, meter_type_id, meter_sub_type_id, loop_id,
                                site_id, building_id, zone_id, is_active, ip_address, port_number,
                                room_code, room_name, phase, circuit, floor, site, site_el,
                                meter_group, max_kwh, subaddress, converter, status, created_by, created_on,
                                redis_datatype, multiply, external_meter_id, ip_converter, lease_number, vr_number
                             )
                             VALUES (
                                $1, $2, $3, $4, $5, $6, $7,
                                $8, $9, $10, true, $11, $12,
                                $13, $14, $15, $16, $17, $18, $19,
                                $20, $21, $22, $23, $24, $25, NOW(),
                                $26, COALESCE($27, 1), $28, $29, $30, $31
                             )
                             RETURNING meter_id`,
                            [
                                meterCode,
                                meterName,
                                modbusAddr,
                                meterBrandId,
                                meterTypeId,
                                meterSubTypeId,
                                loopId,
                                siteId,
                                buildingId,
                                zoneId,
                                ipAddr,
                                portNumber,
                                row.roomCode || null,
                                row.roomName || null,
                                phase,
                                circuit,
                                floor,
                                meterSite,
                                meterSiteEl,
                                meterGroup,
                                maxKwh,
                                subAddress,
                                converter,
                                status,
                                createdBy,
                                el.datatype,
                                multiply,
                                externalMeterId,
                                ipConverter,
                                leaseNumber,
                                vrNumber,
                            ]
                        );
                        savedMeterId = inserted.rows[0]?.meter_id || null;
                    }

                    if (savedMeterId && meterSiteEl) {
                        const strEl = meterSiteEl;
                        // Redis base channel ({siteID}_{addressID}) — the same key ingest writes to
                        // meter_data_realtime.channel, so readers can join on it directly.
                        const meterKey = toMeterKey(strEl, modbusAddr);
                        const keyMatch = meterKey ? /^(\d+)_(\d+)$/.exec(meterKey) : null;
                        const realtimeSiteId = keyMatch
                            ? parseInt(keyMatch[1], 10)
                            : parseInt(strEl.includes('_') ? strEl.split('_')[0] : strEl, 10);
                        const realtimeAddressId = keyMatch ? parseInt(keyMatch[2], 10) : Number(modbusAddr ?? NaN);
                        const realtimeChannel = meterKey || buildRealtimeChannel(siteName, realtimeSiteId, row.loop);
                        if (Number.isFinite(realtimeSiteId) && Number.isFinite(realtimeAddressId)) {
                            // 1. Deactivate any conflicting active mappings:
                            //    - Mappings of this meter to other channels
                            //    - Mappings of this channel to other meters
                            await client.query(
                                `UPDATE realtime_meter_map
                                 SET is_active = false, updated_at = NOW()
                                 WHERE is_active = true
                                   AND (
                                     (meter_id = $1 AND (realtime_site_id <> $2 OR realtime_address_id <> $3 OR COALESCE(channel, '') <> COALESCE($4, '')))
                                     OR
                                     (realtime_site_id = $2 AND realtime_address_id = $3 AND COALESCE(channel, '') = COALESCE($4, ''))
                                   )`,
                                [savedMeterId, realtimeSiteId, realtimeAddressId, realtimeChannel]
                            );

                            // 2. Check if a mapping row for this exact meter and channel already exists
                            const existingMap = await client.query(
                                `SELECT id FROM realtime_meter_map
                                 WHERE realtime_site_id = $1
                                   AND realtime_address_id = $2
                                   AND COALESCE(channel, '') = COALESCE($3, '')
                                   AND meter_id = $4
                                 ORDER BY id LIMIT 1`,
                                [realtimeSiteId, realtimeAddressId, realtimeChannel, savedMeterId]
                            );

                            if (existingMap.rows.length > 0) {
                                await client.query(
                                    `UPDATE realtime_meter_map
                                     SET is_active = true, updated_at = NOW()
                                     WHERE id = $1`,
                                    [existingMap.rows[0].id]
                                );
                            } else {
                                await client.query(
                                    `INSERT INTO realtime_meter_map (
                                        channel, realtime_site_id, realtime_address_id, meter_id, is_active, created_at, updated_at
                                     )
                                     VALUES ($1, $2, $3, $4, true, NOW(), NOW())`,
                                    [realtimeChannel, realtimeSiteId, realtimeAddressId, savedMeterId]
                                );
                            }
                        }
                    }

                    const readingValue = row.currentKwh && Number(row.currentKwh) > 0
                        ? Number(row.currentKwh)
                        : row.previousKwh && Number(row.previousKwh) > 0
                            ? Number(row.previousKwh)
                            : null;
                    if (savedMeterId && readingValue !== null) {
                        await client.query(
                            `INSERT INTO actual_meter_data (meter_id, date_keep, energy_kwh, status)
                             VALUES ($1, NOW(), $2, 'online')`,
                            [savedMeterId, readingValue]
                        );
                        await client.query(
                            `INSERT INTO actual_meter_data_daily (meter_id, date_keep, total_kwh, max_kw, min_kw, avg_kw)
                             VALUES ($1, CURRENT_DATE, $2, 0, 0, 0)
                             ON CONFLICT (meter_id, date_keep) DO UPDATE SET total_kwh = EXCLUDED.total_kwh`,
                            [savedMeterId, readingValue]
                        );
                        await client.query(
                            `INSERT INTO actual_meter_data_monthly (meter_id, year_month, total_kwh, max_kw, avg_kw)
                             VALUES ($1, to_char(CURRENT_DATE, 'YYYY-MM'), $2, 0, 0)
                             ON CONFLICT (meter_id, year_month) DO UPDATE SET total_kwh = EXCLUDED.total_kwh`,
                            [savedMeterId, readingValue]
                        );
                    }
                    if (isUpdate) {
                        results.updated++;
                    } else {
                        results.imported++;
                    }
                    await client.query(`RELEASE SAVEPOINT ${savepointName}`);
                } catch (err: any) {
                    await client.query(`ROLLBACK TO SAVEPOINT ${savepointName}`);
                    results.errors.push({ row: i + 1, message: err.message });
                }
            }

            await client.query('COMMIT');
            await refreshMeterSubscriptions();
        } catch (err: any) {
            await client.query('ROLLBACK');
            throw new AppError(500, 'IMPORT_FAILED', `Import failed: ${err.message}`);
        } finally {
            client.release();
        }

        return results;
    }

    async addManualReading(meterId: number, data: any) {
        const meter = await this.getMeterById(meterId);
        
        let valueColumn = 'energy_kwh';
        // Map based on meter_type_id (1: Electricity/ไฟฟ้า, 2: Water/น้ำ, 3: Gas/แก๊ส)
        if (meter.meter_type_id === 2) {
            valueColumn = 'water_value';
        } else if (meter.meter_type_id === 3) {
            valueColumn = 'gas_value';
        }

        const dateKeep = data.dateKeep ? new Date(data.dateKeep) : new Date();
        const value = data.value !== undefined ? parseFloat(data.value) : 0;

        const result = await query(
            `INSERT INTO actual_meter_data (meter_id, date_keep, ${valueColumn}, status)
             VALUES ($1, $2, $3, 'online') RETURNING *`,
            [meterId, dateKeep, value]
        );
        return result.rows[0];
    }

    async getRecentReadings(meterId: number, limit = 6) {
        const meter = await this.getMeterById(meterId);
        let valueColumn = 'energy_kwh';
        if (meter.meter_type_id === 2) valueColumn = 'water_value';
        else if (meter.meter_type_id === 3) valueColumn = 'gas_value';

        const result = await query(
            `SELECT id, date_keep, ${valueColumn} AS value, status, created_at
             FROM actual_meter_data
             WHERE meter_id = $1 AND ${valueColumn} IS NOT NULL
             ORDER BY date_keep DESC, id DESC
             LIMIT $2`,
            [meterId, limit]
        );
        const rows = result.rows;
        return rows.map((r, i) => {
            const nextRow = rows[i + 1];
            const diff = nextRow != null && nextRow.value != null
                ? Number(r.value) - Number(nextRow.value)
                : null;
            return {
                ...r,
                diff: diff !== null ? Math.round((diff + Number.EPSILON) * 1000) / 1000 : null
            };
        });
    }
}
