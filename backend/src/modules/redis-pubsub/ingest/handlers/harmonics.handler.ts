import { HARMONICS_SNAPSHOT_MINUTES } from '../schema';
import { num, ParsedHeader } from '../messageParser';
import { DatatypeHandler } from './types';

const HARMONIC_ORDERS = Array.from({ length: 32 }, (_, i) => i + 2); // H2..H33
const HARMONIC_COLUMN: Record<string, 'harmonics_vl' | 'harmonics_vll' | 'harmonics_il'> = {
    'HD33-VL': 'harmonics_vl',
    'HD33-VLL': 'harmonics_vll',
    'HD33-IL': 'harmonics_il',
};
const POWER_METER_DATATYPES = ['PM1', 'PM3', 'PM3-THD', 'PM3-THD-DEMAND'];

/** datatype → payload phase suffixes stored in phase1/phase2/phase3. */
export const HARMONIC_PHASES: Record<string, [string, string, string]> = {
    'HD33-VL': ['VL1', 'VL2', 'VL3'],
    'HD33-VLL': ['VL12', 'VL23', 'VL31'],
    'HD33-IL': ['IL1', 'IL2', 'IL3'],
};

export const floorToBucket = (date: Date, minutes = HARMONICS_SNAPSHOT_MINUTES): Date => {
    const size = minutes * 60 * 1000;
    return new Date(Math.floor(date.getTime() / size) * size);
};

/** Returns [phase1, phase2, phase3]; index 0 = H2 (Postgres index 1). Missing values → null. */
export const extractHarmonics = (datatype: string, data: Record<string, any>): Array<Array<number | null>> => {
    const phases = HARMONIC_PHASES[datatype];
    if (!phases) throw new Error(`No harmonic phase mapping for ${datatype}`);
    return phases.map((phase) => HARMONIC_ORDERS.map((h) => num(data[`H${h}_${phase}`])));
};

/**
 * JSON copied onto the latest power-meter row for the same base channel.
 * `device_datetime` travels with it so a delayed HD33 message cannot replace a newer spectrum.
 */
export const buildHarmonicsSnapshot = (header: ParsedHeader, data: Record<string, any>) => {
    const phases = HARMONIC_PHASES[header.datatype];
    const values = extractHarmonics(header.datatype, data);
    return {
        source_channel: header.sourceChannel,
        datatype: header.datatype,
        device: header.device,
        code: header.code,
        device_datetime: header.deviceDatetime.toISOString(),
        harmonic_orders: HARMONIC_ORDERS,
        phases: Object.fromEntries(phases.map((phase, index) => [phase, values[index]])),
    };
};

export const buildHarmonicsRow = (header: ParsedHeader, data: Record<string, any>) => {
    const snapshot = buildHarmonicsSnapshot(header, data);
    const phases = HARMONIC_PHASES[header.datatype];
    const [phase1, phase2, phase3] = phases.map((phase) => snapshot.phases[phase]);
    return [
        header.siteId, header.addressId, header.datatype,
        floorToBucket(header.deviceDatetime),
        phase1, phase2, phase3,
        header.device, header.code, header.deviceDatetime,
    ];
};

/**
 * HD33-* harmonic spectra. Stored as one snapshot per HARMONICS_SNAPSHOT_MINUTES bucket
 * (default 15 min); later messages in the same bucket overwrite it, so each row holds
 * the latest sample of its bucket (same convention as the 15-minute aggregation).
 */
export const harmonicsHandler: DatatypeHandler = {
    name: 'harmonics',
    datatypes: Object.keys(HARMONIC_PHASES),
    async save(client, header, data) {
        const snapshot = buildHarmonicsSnapshot(header, data);
        await client.query(
            `INSERT INTO meter_harmonics_realtime (
                site_id, address_id, datatype, bucket_start,
                phase1, phase2, phase3, device, code, device_datetime
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT (site_id, address_id, datatype, bucket_start) DO UPDATE SET
                phase1 = EXCLUDED.phase1,
                phase2 = EXCLUDED.phase2,
                phase3 = EXCLUDED.phase3,
                device = EXCLUDED.device,
                code = EXCLUDED.code,
                device_datetime = EXCLUDED.device_datetime,
                received_at = NOW(),
                sample_count = meter_harmonics_realtime.sample_count + 1
             WHERE EXCLUDED.device_datetime >= meter_harmonics_realtime.device_datetime`,
            buildHarmonicsRow(header, data)
        );

        // HD33 messages carry no kWh and must never create a new row in
        // meter_data_realtime.  Instead, merge their spectrum into the latest PM row
        // for this physical meter ({site_id}_{address_id}).
        const column = HARMONIC_COLUMN[header.datatype];
        await client.query(
            `UPDATE meter_data_realtime AS r
             SET ${column} = $1::jsonb
             WHERE r.id = (
                SELECT latest.id
                FROM meter_data_realtime latest
                WHERE latest.channel = $2
                  AND latest.site_id = $3
                  AND latest.address_id = $4
                  AND latest.datatype = ANY($5::varchar[])
                ORDER BY latest.device_datetime DESC, latest.id DESC
                LIMIT 1
             )
             AND (
                r.${column} IS NULL
                OR COALESCE((r.${column} ->> 'device_datetime')::timestamptz, '-infinity'::timestamptz) <= $6::timestamptz
             )`,
            [JSON.stringify(snapshot), header.baseChannel, header.siteId, header.addressId, POWER_METER_DATATYPES, header.deviceDatetime]
        );
    },
};
