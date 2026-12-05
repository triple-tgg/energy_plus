import React, { useEffect, useMemo, useState } from 'react';
import { CalendarClock, RotateCcw, Save } from 'lucide-react';
import { billingApi } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useLanguage } from '../../contexts/LanguageContext';
import { useTheme } from '../../contexts/ThemeContext';

const MONO = 'ui-monospace, "SFMono-Regular", Menlo, "Cascadia Mono", monospace';

const pad = (n: number) => String(n).padStart(2, '0');
const cutoffOf = (y: number, m: number, day: number | null) => {
    const d = new Date(Date.UTC(y, m - 1, 1));
    const yy = d.getUTCFullYear();
    const mm = d.getUTCMonth() + 1;
    const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    return `${yy}-${pad(mm)}-${pad(day ? Math.min(day, last) : last)}`;
};

/**
 * Global billing-cycle setting (วันตัดรอบมิเตอร์).
 * Used by Energy Monthly / TOU Monthly / Comparison reports.
 */
const BillingCycleCard: React.FC = () => {
    const { t } = useLanguage();
    const { theme } = useTheme();
    const { user } = useAuth();
    const isAdmin = user?.role === 'admin';
    const dark = theme === 'dark';

    const [cutoffDay, setCutoffDay] = useState<string>('');
    const [saved, setSaved] = useState<number | null>(null);
    const [meta, setMeta] = useState<{ updatedBy?: string; updatedAt?: string }>({});
    const [saving, setSaving] = useState(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

    useEffect(() => {
        billingApi.getSettings()
            .then((res) => {
                const d = res.data.data || {};
                setSaved(d.cutoffDay ?? null);
                setCutoffDay(d.cutoffDay ? String(d.cutoffDay) : '');
                setMeta({ updatedBy: d.updatedBy, updatedAt: d.updatedAt });
            })
            .catch(console.error);
    }, []);

    const dayNum = cutoffDay === '' ? null : Number(cutoffDay);
    const invalid = dayNum !== null && (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31);
    const dirty = (dayNum ?? null) !== (saved ?? null);

    // Preview: billing month = current month
    const preview = useMemo(() => {
        if (invalid) return null;
        const now = new Date();
        const y = now.getFullYear();
        const m = now.getMonth() + 1;
        return { month: `${y}-${pad(m)}`, prev: cutoffOf(y, m - 1, dayNum), curr: cutoffOf(y, m, dayNum) };
    }, [dayNum, invalid]);

    const handleSave = async () => {
        if (invalid) return;
        setSaving(true);
        setMsg(null);
        try {
            const res = await billingApi.updateSettings({ cutoffDay: dayNum });
            const d = res.data.data || {};
            setSaved(d.cutoffDay ?? null);
            setMeta({ updatedBy: d.updatedBy, updatedAt: d.updatedAt });
            setMsg({ ok: true, text: t('บันทึกวันตัดรอบแล้ว', 'Cut-off day saved') });
        } catch (err: any) {
            setMsg({ ok: false, text: err.response?.data?.message || t('บันทึกไม่สำเร็จ', 'Save failed') });
        }
        setSaving(false);
    };

    const border = dark ? '#2A313C' : '#D4D1C0';
    const panel = dark ? '#161B22' : '#FBFAF4';
    const sub = dark ? '#8B98A6' : '#6B6A5E';

    return (
        <section
            id="billing-cycle-card"
            style={{ background: panel, border: `1px solid ${border}`, borderLeft: '4px solid #0ea5a4', padding: '14px 20px', marginBottom: 20 }}
        >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                <div style={{ width: 32, height: 32, borderRadius: 8, background: 'rgba(14,165,164,0.12)', color: '#0ea5a4', display: 'grid', placeItems: 'center' }}>
                    <CalendarClock size={18} />
                </div>
                <div>
                    <div style={{ fontFamily: MONO, fontWeight: 700, fontSize: 13, letterSpacing: 1.2 }}>
                        BILLING CYCLE // {t('วันตัดรอบมิเตอร์', 'METER CUT-OFF DAY')}
                    </div>
                    <div style={{ fontSize: 11, color: sub }}>
                        {t(
                            'ใช้กับรายงานรายเดือน / TOU รายเดือน / เปรียบเทียบ — หน่วยที่ใช้ = ค่า kWh ณ วันตัดรอบเดือนนี้ − เดือนก่อน (ค่าสุดท้ายของวัน, ถ้าไม่มีจะย้อนไปค่าก่อนหน้า). ถ้าติดลบ (มิเตอร์วน) = Max kWh + ผลต่าง',
                            'Used by Monthly / TOU Monthly / Comparison reports — units = kWh at this cut-off − previous cut-off (last reading of the day, looks back if missing). Negative (roll-over) = Max kWh + difference'
                        )}
                    </div>
                </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16, flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
                    {t('ตัดรอบทุกวันที่', 'Cut-off on day')}
                    <input
                        id="billing-cutoff-day"
                        type="number"
                        min={1}
                        max={31}
                        placeholder={t('สิ้นเดือน', 'End of month')}
                        value={cutoffDay}
                        disabled={!isAdmin}
                        onChange={(e) => setCutoffDay(e.target.value)}
                        className="form-input"
                        style={{ width: 140, fontFamily: MONO, borderColor: invalid ? '#dc2626' : undefined }}
                    />
                </label>

                {isAdmin && (
                    <>
                        <button
                            id="billing-cutoff-save"
                            className="btn btn-primary"
                            onClick={handleSave}
                            disabled={saving || invalid || !dirty}
                            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                        >
                            <Save size={14} /> {saving ? t('กำลังบันทึก...', 'Saving...') : t('บันทึก', 'Save')}
                        </button>
                        {cutoffDay !== '' && (
                            <button
                                id="billing-cutoff-reset"
                                className="btn btn-secondary"
                                onClick={() => setCutoffDay('')}
                                style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                                title={t('ใช้รอบสิ้นเดือน', 'Use end of month')}
                            >
                                <RotateCcw size={14} /> {t('สิ้นเดือน', 'End of month')}
                            </button>
                        )}
                    </>
                )}

                {preview && (
                    <div style={{ fontSize: 12, color: sub, fontFamily: MONO, lineHeight: 1.6 }}>
                        {t('ตัวอย่างรอบบิล', 'Example')} {preview.month}:&nbsp;
                        <b style={{ color: 'inherit' }}>{preview.prev}</b> 24:00 → <b style={{ color: 'inherit' }}>{preview.curr}</b> 24:00
                        <br />
                        {t('มิเตอร์วน: ก่อน 9,000 / นี้ 100 / Max 9,999 → 9,999 + (100 − 9,000) = 1,099', 'Roll-over: prev 9,000 / now 100 / Max 9,999 → 9,999 + (100 − 9,000) = 1,099')}
                    </div>
                )}
            </div>

            {invalid && <div style={{ color: '#dc2626', fontSize: 12, marginTop: 6 }}>{t('ระบุ 1–31 หรือเว้นว่าง (= สิ้นเดือน)', 'Enter 1–31 or leave empty (= end of month)')}</div>}
            {msg && <div style={{ color: msg.ok ? '#16a34a' : '#dc2626', fontSize: 12, marginTop: 6 }}>{msg.text}</div>}
            {meta.updatedAt && (
                <div style={{ fontSize: 11, color: sub, marginTop: 6 }}>
                    {t('แก้ไขล่าสุด', 'Last updated')}: {new Date(meta.updatedAt).toLocaleString()} {meta.updatedBy ? `· ${meta.updatedBy}` : ''}
                </div>
            )}
        </section>
    );
};

export default BillingCycleCard;
