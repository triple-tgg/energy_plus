import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import DataTable from '../../components/ui/DataTable';
import Modal from '../../components/ui/Modal';
import { metersApi, sitesApi, licenseApi } from '../../api/client';
import { useLanguage } from '../../contexts/LanguageContext';
import { useDialog } from '../../contexts/DialogContext';
import { useTheme } from '../../contexts/ThemeContext';
import { useAuth } from '../../contexts/AuthContext';
import { AlertTriangle, History, AlertCircle, Info, CheckCircle2 } from 'lucide-react';
import * as XLSX from 'xlsx';

const MONO = 'ui-monospace, "SFMono-Regular", Menlo, "Cascadia Mono", monospace';

const THEMES = {
    light: {
        bg: '#EAE7DA', panel: '#FBFAF4', panel2: '#F1EFE3', ink: '#23261E', sub: '#6E705F',
        line: '#D4D1C0', bar: '#F1EFE3', barSub: '#8A8C7A', accent: '#2B4C7E',
        successBg: '#16a34a', infoBg: '#2B4C7E', darkBg: '#23261E', warnBg: '#92400e',
    },
    dark: {
        bg: '#F0F2F5', panel: '#FFFFFF', panel2: '#F5F6F8', ink: '#1A1D23', sub: '#5F6B7A',
        line: '#D8DCE3', bar: '#E8EBF0', barSub: '#8892A0', accent: '#2B6CB0',
        successBg: '#34d399', infoBg: '#36C2CE', darkBg: '#1C232E', warnBg: '#fbbf24',
    },
};

interface MeterForm {
    meterCode: string;
    meterName: string;
    address: string;
    meterBrandId: string;
    meterTypeId: string;
    meterSubTypeId: string;
    loopId: string;
    siteId: string;
    buildingId: string;
    zoneId: string;
    ipAddress: string;
    portNumber: string;
    roomCode: string;
    roomName: string;
    phase: string;
    circuit: string;
    floor: string;
    status: string;
    parentMeterId: string;
    isActive: boolean;
    leaseNumber: string;
    vrNumber: string;
}

const emptyForm: MeterForm = {
    meterCode: '', meterName: '', address: '', meterBrandId: '', meterTypeId: '', meterSubTypeId: '',
    loopId: '', siteId: '', buildingId: '', zoneId: '', ipAddress: '', portNumber: '',
    roomCode: '', roomName: '', phase: '', circuit: '', floor: '', status: 'Manual',
    parentMeterId: '', isActive: true,
    leaseNumber: '', vrNumber: '',
};

// Excel column mapping for meter import (supporting standard & final multi-sheet template)
interface ParsedMeter {
    no?: number | string | null;
    status?: string;
    address: string;
    subaddress?: number | null;
    circuit: string;
    siteName: string;
    siteEl: number | string | null;
    building: string;
    floor: number | null;
    zone: string;
    roomCode: string;
    roomName: string;
    meterGroup?: string;
    meterType: string;
    meterSubType?: string;
    meterCode: string;
    meterName: string;
    meterModel: string;
    maxKwh?: number | null;
    phase: number | string | null;
    loop: number | null;
    ipAddress: string;
    portNumber: number | null;
    converter?: string;
    multiply?: number | null;
    externalMeterId?: string;
    ipConverter?: string;
    leaseNumber?: string;
    vrNumber?: string;
    previousKwh?: number | null;
    currentKwh?: number | null;
}

// ==========================================
// Meter Import file layout (shared by TEMPLATE download and EXPORT so the exported file can be re-imported).
// Same layout as "M Soft Import_template": row 1 blank, row 2 data-owner labels, row 3 headers, data from row 4.
// ==========================================
const METER_IMPORT_HEADERS = [
    'No.', 'Status', 'Circuit', 'Site', '(Site EL)', 'Building', 'Floor', 'Zone',
    'Room Code', 'Room Name', 'Meter Group', 'Meter Type', 'Sub Type', 'Meter Code', 'Meter Name',
    'Meter Model', 'Max kwh', 'Address', 'Subaddress', 'Phase', 'Loop No.',
    'IP Address', 'Port', 'Converter', 'Multiply', 'Meter ID', 'IP Converter',
    'เลขที่สัญญา', 'VR NUMBER', 'Electrical Template', 'Water Template'
];
const SYS = 'ข้อมูลระบบ';
const CUS = 'ลูกค้ากำหนด';
const METER_IMPORT_OWNER_ROW = [
    null, null, SYS, CUS, 'K.Ukrit', CUS, CUS, CUS, CUS, CUS, CUS, SYS, SYS, CUS, CUS,
    SYS, SYS, SYS, SYS, SYS, SYS, CUS, CUS, SYS, SYS, CUS, CUS, CUS, 'Rate', SYS, SYS
];
const METER_IMPORT_COL_WIDTHS = [
    11.9, 11.9, 11.9, 22.9, 22.9, 16.6, 12.1, 27.1, 15.8, 19.7, 11.9, 11.9, 13.1, 15.8, 38.6,
    16.9, 18.1, 11.9, 13.5, 12.2, 13.8, 15.8, 14.2, 14.4, 10.1, 13.2, 20.7, 17.2, 17.2, 19.6, 19.6
];

const METER_IMPORT_GUIDE_HEADERS = ['Field Name', 'ชื่อคอลัมน์ (TH)', 'Description (EN)', 'ความสำคัญ / ตัวอย่าง (Examples)'];
const METER_IMPORT_GUIDE_ROWS = [
    ['No.', 'ลำดับ', 'Row sequence number', '1, 2, 3...'],
    ['Status', 'สถานะมิเตอร์', 'Meter connection mode', 'Manual, Auto'],
    ['Circuit', 'วงจรไฟฟ้า / วัตถุประสงค์', 'Circuit / Panel identification', 'Main MDB, Sub Meter, Air Condition, Lighting'],
    ['Site', 'ชื่อไซต์ / โครงการ', 'Site Name (Auto-created if not exists)', 'วรรณวนัช เบเกอรี่, Headquarter'],
    ['(Site EL)', 'Redis Channel ({siteID}_{addressID}_{datatype}) — ระบบเก็บ siteID_addressID เป็น Site EL และแยก datatype ไว้', 'Redis channel; datatype suffix is optional and stored separately', '5001_1_PM3-THD, 5001_2_PM3, 5001_1, 1000'],
    ['Building', 'ชื่ออาคาร', 'Building Name (Auto-created if not exists)', 'Building A, อาคารผลิต, Main Building'],
    ['Floor', 'ชั้น', 'Floor designation (text or number)', '1, 2, 3, G, B1, FL.1'],
    ['Zone', 'ชื่อโซน / พื้นที่', 'Zone Name (Auto-created if not exists)', 'Production, Kitchen, Office, Common Area'],
    ['Room Code', 'รหัสห้อง', 'Room Code', 'R-101, R-102, K-01'],
    ['Room Name', 'ชื่อห้อง', 'Room Name', 'Main Pump Room, Oven Area, Server Room'],
    ['Meter Group', 'กลุ่มมิเตอร์', 'Meter grouping', 'ส่วนกลาง, Tenant, Utilities, Production'],
    ['Meter Type', 'ประเภทมิเตอร์', 'Meter type (Power, Water, ...). Legacy values MDB / DB / ELE / KWH are treated as Power + that sub type', 'Power, Water'],
    ['Sub Type', 'ประเภทย่อย', 'Meter sub type of the Meter Type', 'MDB (เมนหลัก), DB (ตู้กระจายไฟย่อย), ELE, KWH, PFC'],
    ['Meter Code', 'รหัสมิเตอร์ (ต้องไม่ซ้ำกัน)', 'Unique Meter Code (Required)', 'MTR-001, MTR-002, WAT-001'],
    ['Meter Name', 'ชื่อมิเตอร์', 'Meter display name', 'Main Production Meter, Oven Meter 1'],
    ['Meter Model', 'ยี่ห้อและรุ่นมิเตอร์', 'Model Name (Auto-created if not exists)', 'MPR-45S, PM5110, SDM630, M4M 30'],
    ['Max kwh', 'พิกัดกำลังไฟฟ้าสูงสุด (kWh)', 'Maximum kWh rating limit', '5000, 2000, 1000'],
    ['Address', 'Modbus Address (ตัวเลข) — เว้นว่างได้สำหรับมิเตอร์ Manual/ห้องว่าง', 'Modbus Slave ID / Address (1-247); may be blank', '1, 2, 3...'],
    ['Subaddress', 'Subaddress ย่อย (ถ้ามี)', 'Subaddress for multi-channel devices', '1, 2'],
    ['Phase', 'เฟสไฟฟ้า', 'Electrical Phase system', '3P4W, 3P3W, 1P2W, 3, 1'],
    ['Loop No.', 'หมายเลข Loop หรือ Port', 'Loop / Channel number', '1, 2'],
    ['IP Address', 'ไอพี Converter / Datalogger', 'Hardware Gateway IP address', '192.168.1.100'],
    ['Port', 'พอร์ตการสื่อสาร', 'Communication port (e.g. 502 Modbus TCP)', '502, 4001, 23'],
    ['Converter', 'ชื่อรุ่นตัวแปลงสัญญาณ / Datalogger', 'Converter device model', 'EL-300E(10), USR-TCP232, Moxa'],
    ['Multiply', 'ตัวคูณ (CT ratio) — ปัจจุบันเก็บไว้อ้างอิง', 'Multiplier (stored for reference)', '1, 40, 80'],
    ['Meter ID', 'รหัสมิเตอร์จากระบบภายนอก / การไฟฟ้า', 'External meter ID', '4901234567'],
    ['IP Converter', 'Host/DDNS ของ Converter', 'Converter public host / DDNS', 'ke111pmt.ddns.net'],
    ['เลขที่สัญญา', 'เลขที่สัญญาเช่า', 'Lease / contract number', 'L-2026-001'],
    ['VR NUMBER', 'เลข VR', 'VR number', 'VR-0001'],
    ['Electrical Template', 'Template อัตราค่าไฟ (ยังไม่ใช้ในการนำเข้า)', 'Electrical rate template (not imported yet)', ''],
    ['Water Template', 'Template อัตราค่าน้ำ (ยังไม่ใช้ในการนำเข้า)', 'Water rate template (not imported yet)', ''],
];

const blankToNull = (v: any) => (v === undefined || v === null || v === '' ? null : v);
const numOrNull = (v: any) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : v;
};

/** Rebuild the full Redis channel ("5001_1" + "PM3-THD" → "5001_1_PM3-THD"); the import splits it again. */
const toImportSiteEl = (m: any): string | null => {
    const el = String(m.site_el ?? '').trim();
    if (!el) return null;
    const dt = String(m.redis_datatype ?? '').trim();
    return dt && /^\d+_\d+$/.test(el) ? `${el}_${dt}` : el;
};

const meterToImportRow = (m: any, idx: number): any[] => [
    idx + 1,
    blankToNull(m.status),
    blankToNull(m.circuit),
    blankToNull(m.site_name || m.site),
    toImportSiteEl(m),
    blankToNull(m.building_name),
    numOrNull(m.floor),
    blankToNull(m.zone_name),
    blankToNull(m.room_code),
    blankToNull(m.room_name),
    blankToNull(m.meter_group),
    blankToNull(m.meter_type_name),
    blankToNull(m.sub_type_name),
    blankToNull(m.meter_code),
    blankToNull(m.meter_name),
    blankToNull(m.model_name || m.meter_brand_name),
    numOrNull(m.max_kwh),
    numOrNull(m.address),
    numOrNull(m.subaddress),
    numOrNull(m.phase),
    numOrNull(m.loop_no),
    blankToNull(m.ip_address),
    numOrNull(m.port_number),
    blankToNull(m.converter),
    numOrNull(m.multiply),
    blankToNull(m.external_meter_id),
    blankToNull(m.ip_converter),
    blankToNull(m.lease_number),
    blankToNull(m.vr_number),
    null, // Electrical Template (not stored yet)
    null, // Water Template (not stored yet)
];

const writeMeterImportWorkbook = (rows: any[][], fileName: string, opts: { withGuide?: boolean } = {}) => {
    const ws = XLSX.utils.aoa_to_sheet([[], METER_IMPORT_OWNER_ROW, METER_IMPORT_HEADERS, ...rows]);
    ws['!cols'] = METER_IMPORT_COL_WIDTHS.map((wch) => ({ wch }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Meter Import');
    if (opts.withGuide) {
        const wsGuide = XLSX.utils.aoa_to_sheet([METER_IMPORT_GUIDE_HEADERS, ...METER_IMPORT_GUIDE_ROWS]);
        wsGuide['!cols'] = [{ wch: 16 }, { wch: 42 }, { wch: 42 }, { wch: 45 }];
        XLSX.utils.book_append_sheet(wb, wsGuide, 'Guide & Description');
    }
    XLSX.writeFile(wb, fileName);
};

const MetersPage: React.FC = () => {
    const { user } = useAuth();
    const navigate = useNavigate();
    const { t, language } = useLanguage();
    const { notify, confirm } = useDialog();
    const { theme } = useTheme();
    const C = THEMES[theme];
    const [data, setData] = useState<any[]>([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(10);
    const [loading, setLoading] = useState(true);
    const [licenseStatus, setLicenseStatus] = useState<any>(null);

    // Lookup data
    const [sites, setSites] = useState<any[]>([]);
    const [buildings, setBuildings] = useState<any[]>([]);
    const [zones, setZones] = useState<any[]>([]);
    const [brands, setBrands] = useState<any[]>([]);
    const [types, setTypes] = useState<any[]>([]);
    const [loops, setLoops] = useState<any[]>([]);

    // Modal
    const [showModal, setShowModal] = useState(false);
    const [editId, setEditId] = useState<number | null>(null);
    const [form, setForm] = useState<MeterForm>(emptyForm);
    const [saving, setSaving] = useState(false);
    const [formError, setFormError] = useState('');

    // Delete
    const [showDelete, setShowDelete] = useState(false);
    const [deleteTarget, setDeleteTarget] = useState<any>(null);
    const [deleting, setDeleting] = useState(false);
    const [successMsg, setSuccessMsg] = useState('');

    // Manual entry modal states
    const [showManualModal, setShowManualModal] = useState(false);
    const [selectedMeterForManual, setSelectedMeterForManual] = useState<any>(null);
    const [manualDateKeep, setManualDateKeep] = useState('');
    const [manualValue, setManualValue] = useState('');
    const [manualSaving, setManualSaving] = useState(false);
    const [manualError, setManualError] = useState('');
    const [recentReadings, setRecentReadings] = useState<any[]>([]);
    const [loadingRecent, setLoadingRecent] = useState(false);

    // QR Code modal states
    const [showQrModal, setShowQrModal] = useState(false);
    const [selectedMeterForQr, setSelectedMeterForQr] = useState<any>(null);

    // Filter states (temp selections)
    const [tempMeterTypeId, setTempMeterTypeId] = useState('');
    const [tempMeterSubTypeId, setTempMeterSubTypeId] = useState('');
    const [tempSiteId, setTempSiteId] = useState('');
    const [tempBuildingId, setTempBuildingId] = useState('');
    const [tempZoneId, setTempZoneId] = useState('');

    // Applied filter states
    const [filterMeterTypeId, setFilterMeterTypeId] = useState('');
    const [filterMeterSubTypeId, setFilterMeterSubTypeId] = useState('');
    const [filterSiteId, setFilterSiteId] = useState('');
    const [filterBuildingId, setFilterBuildingId] = useState('');
    const [filterZoneId, setFilterZoneId] = useState('');

    // Search (searchInput = raw typing, search = debounced value sent to API)
    const [searchInput, setSearchInput] = useState('');
    const [search, setSearch] = useState('');

    useEffect(() => {
        const trimmed = searchInput.trim();
        if (trimmed === search) return;
        const timer = setTimeout(() => {
            setSearch(trimmed);
            setPage(1);
        }, 400);
        return () => clearTimeout(timer);
    }, [searchInput, search]);

    // Header manual entry selection
    const [allMetersForSelect, setAllMetersForSelect] = useState<any[]>([]);
    const [manualMeterSelectId, setManualMeterSelectId] = useState('');

    // Import
    const [showImportPreview, setShowImportPreview] = useState(false);
    const [parsedMeters, setParsedMeters] = useState<ParsedMeter[]>([]);
    const [importFileName, setImportFileName] = useState('');
    const [availableSheets, setAvailableSheets] = useState<string[]>([]);
    const [selectedSheet, setSelectedSheet] = useState<string>('');
    const [currentWorkbook, setCurrentWorkbook] = useState<any>(null);
    const [importing, setImporting] = useState(false);
    const [importResult, setImportResult] = useState<any>(null);
    const [showImportResult, setShowImportResult] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const fetchData = useCallback(async () => {
        setLoading(true);
        try {
            const params: any = { page, limit };
            if (filterMeterTypeId) params.meterTypeId = filterMeterTypeId;
            if (filterMeterSubTypeId) params.meterSubTypeId = filterMeterSubTypeId;
            if (filterSiteId) params.siteId = filterSiteId;
            if (filterBuildingId) params.buildingId = filterBuildingId;
            if (filterZoneId) params.zoneId = filterZoneId;
            if (search) params.search = search;
            const res = await metersApi.getAll(params);
            setData(res.data.data || []);
            setTotal(res.data.pagination?.total || 0);
        } catch (err) { console.error(err); }
        setLoading(false);
    }, [page, limit, filterMeterTypeId, filterMeterSubTypeId, filterSiteId, filterBuildingId, filterZoneId, search]);

    const fetchLookups = useCallback(async () => {
        try {
            const [sRes, bRes, zRes, brRes, tRes, lRes] = await Promise.all([
                sitesApi.getAll({ limit: 200, activeOnly: true }),
                sitesApi.getAllBuildings({ limit: 200 }),
                sitesApi.getZones({ limit: 200 }),
                metersApi.getBrands({ limit: 200 }),
                metersApi.getTypes({ limit: 200 }),
                metersApi.getLoops({ limit: 200 }),
            ]);
            setSites(sRes.data.data || []);
            setBuildings(bRes.data.data || []);
            setZones(zRes.data.data || []);
            setBrands(brRes.data.data || []);
            setTypes(tRes.data.data || []);
            setLoops(lRes.data.data || []);
        } catch (err) { console.error(err); }
    }, []);

    const fetchLicenseStatus = useCallback(async () => {
        try {
            const res = await licenseApi.getStatus();
            if (res.data?.success && res.data?.data) {
                setLicenseStatus(res.data.data);
            }
        } catch (err) {
            console.error('Failed to load license status:', err);
        }
    }, []);

    useEffect(() => { fetchData(); fetchLicenseStatus(); }, [fetchData, fetchLicenseStatus]);
    useEffect(() => { fetchLookups(); }, [fetchLookups]);
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const manualIdStr = params.get('manual_id');
        if (manualIdStr) {
            const meterId = parseInt(manualIdStr);
            if (!isNaN(meterId)) {
                metersApi.getById(meterId)
                    .then(res => {
                        if (res.data?.data) {
                            handleOpenManualModal(res.data.data);
                        }
                    })
                    .catch(err => console.error('Failed to fetch meter for manual entry:', err))
                    .finally(() => {
                        window.history.replaceState({}, document.title, window.location.pathname);
                    });
            }
        }
    }, []);
    useEffect(() => {
        if (successMsg) {
            const timer = setTimeout(() => setSuccessMsg(''), 3000);
            return () => clearTimeout(timer);
        }
    }, [successMsg]);

    // Filter buildings by selected site
    const filteredBuildings = form.siteId
        ? buildings.filter(b => b.site_id?.toString() === form.siteId)
        : buildings;

    // Filter lookups for top filter bar
    const filteredFilterBuildings = tempSiteId
        ? buildings.filter(b => b.site_id?.toString() === tempSiteId)
        : buildings;

    const filteredFilterZones = tempBuildingId
        ? zones.filter(z => z.building_id?.toString() === tempBuildingId)
        : zones;

    const isQuotaFull = licenseStatus && (licenseStatus.usedMeters >= licenseStatus.maxMeters || licenseStatus.isExpired);

    const handleCreate = () => {
        if (isQuotaFull) {
            notify(t(
                `⚠️ ไม่สามารถเพิ่มมิเตอร์ได้ เนื่องจากครบโควตา License แล้ว (${licenseStatus?.usedMeters}/${licenseStatus?.maxMeters} ตัว)\n\nกรุณาติดต่อผู้ดูแลระบบ หรือไปที่เมนู Settings > License เพื่ออัปเกรด License Key`,
                `⚠️ Cannot add meter: License quota limit reached (${licenseStatus?.usedMeters}/${licenseStatus?.maxMeters} meters).\n\nPlease go to "Settings > License" to upgrade your License Key.`
            ));
            return;
        }
        setEditId(null);
        setForm(emptyForm);
        setFormError('');
        setShowModal(true);
    };

    const handleEdit = (row: any) => {
        setEditId(row.meter_id);
        setForm({
            meterCode: row.meter_code || '',
            meterName: row.meter_name || '',
            leaseNumber: row.lease_number || '',
            vrNumber: row.vr_number || '',
            address: row.address?.toString() || '',
            meterBrandId: row.meter_brand_id?.toString() || '',
            meterTypeId: row.meter_type_id?.toString() || '',
            meterSubTypeId: row.meter_sub_type_id?.toString() || '',
            loopId: row.loop_id?.toString() || '',
            siteId: row.site_id?.toString() || '',
            buildingId: row.building_id?.toString() || '',
            zoneId: row.zone_id?.toString() || '',
            ipAddress: row.ip_address || '',
            portNumber: row.port_number?.toString() || '',
            roomCode: row.room_code || '',
            roomName: row.room_name || '',
            phase: row.phase?.toString() || '',
            circuit: row.circuit?.toString() || '',
            floor: row.floor?.toString() || '',
            status: row.status || 'Manual',
            parentMeterId: row.parent_meter_id?.toString() || '',
            isActive: row.is_active ?? true,
        });
        setFormError('');
        setShowModal(true);
    };

    const handleSave = async () => {
        if (!form.meterCode.trim()) { setFormError(t('กรุณากรอกรหัสมิเตอร์', 'Meter Code is required')); return; }
        if (!form.meterName.trim()) { setFormError(t('กรุณากรอกชื่อมิเตอร์', 'Meter Name is required')); return; }
        setSaving(true); setFormError('');
        try {
            const payload = {
                ...form,
                leaseNumber: form.leaseNumber?.trim() || null,
                vrNumber: form.vrNumber?.trim() || null,
                address: form.address || null,
                meterBrandId: form.meterBrandId ? parseInt(form.meterBrandId) : null,
                meterTypeId: form.meterTypeId ? parseInt(form.meterTypeId) : null,
                meterSubTypeId: form.meterSubTypeId ? parseInt(form.meterSubTypeId) : null,
                loopId: form.loopId ? parseInt(form.loopId) : null,
                siteId: form.siteId ? parseInt(form.siteId) : null,
                buildingId: form.buildingId ? parseInt(form.buildingId) : null,
                zoneId: form.zoneId ? parseInt(form.zoneId) : null,
                portNumber: form.portNumber ? parseInt(form.portNumber) : null,
                phase: form.phase ? parseInt(form.phase) : null,
                circuit: form.circuit || null,
                floor: form.floor ? parseInt(form.floor) : null,
                status: form.status || 'Manual',
                parentMeterId: form.parentMeterId ? parseInt(form.parentMeterId) : null,
            };
            if (editId) {
                await metersApi.update(editId, payload);
                setSuccessMsg(t('อัปเดตมิเตอร์สำเร็จ!', 'Meter updated successfully!'));
            } else {
                await metersApi.create(payload);
                setSuccessMsg(t('สร้างมิเตอร์สำเร็จ!', 'Meter created successfully!'));
            }
            setShowModal(false); fetchData();
        } catch (err: any) { setFormError(err.response?.data?.message || t('บันทึกมิเตอร์ล้มเหลว', 'Failed to save meter')); }
        setSaving(false);
    };

    const handleDeleteClick = (row: any) => { setDeleteTarget(row); setShowDelete(true); };

    const handleDeleteConfirm = async () => {
        if (!deleteTarget) return;
        setDeleting(true);
        try {
            await metersApi.delete(deleteTarget.meter_id);
            setSuccessMsg(t('ลบมิเตอร์สำเร็จ!', 'Meter deleted successfully!'));
            setShowDelete(false); setDeleteTarget(null); fetchData();
        } catch (err: any) { notify(err.response?.data?.message || t('ลบมิเตอร์ล้มเหลว', 'Failed to delete meter')); }
        setDeleting(false);
    };

    const loadRecentReadings = async (meterId: number) => {
        setLoadingRecent(true);
        try {
            const res = await metersApi.getRecentReadings(meterId, 6);
            setRecentReadings(res.data.data || []);
        } catch (err) {
            console.error('Failed to load recent readings:', err);
            setRecentReadings([]);
        } finally {
            setLoadingRecent(false);
        }
    };

    const handleOpenManualModal = (row: any) => {
        setSelectedMeterForManual(row);
        const todayStr = new Date().toLocaleDateString('en-CA');
        setManualDateKeep(todayStr);
        setManualValue('');
        setManualError('');
        setShowManualModal(true);
        if (row?.meter_id) {
            loadRecentReadings(row.meter_id);
        } else {
            setRecentReadings([]);
        }
    };

    const handleOpenQrModal = (row: any) => {
        setSelectedMeterForQr(row);
        setShowQrModal(true);
    };

    // Export the meter list (current filters / search, all pages) in the exact Meter Import format
    const [exporting, setExporting] = useState(false);
    const handleExportMeters = async () => {
        setExporting(true);
        try {
            const params: any = { all: true };
            if (filterMeterTypeId) params.meterTypeId = filterMeterTypeId;
            if (filterMeterSubTypeId) params.meterSubTypeId = filterMeterSubTypeId;
            if (filterSiteId) params.siteId = filterSiteId;
            if (filterBuildingId) params.buildingId = filterBuildingId;
            if (filterZoneId) params.zoneId = filterZoneId;
            if (search) params.search = search;

            const res = await metersApi.getAll(params);
            const meters: any[] = [...(res.data.data || [])].sort((a, b) => Number(a.meter_id) - Number(b.meter_id));
            if (meters.length === 0) {
                notify(t('ไม่มีข้อมูลมิเตอร์', 'No meter data found'));
                return;
            }
            const d = new Date();
            const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
            writeMeterImportWorkbook(meters.map(meterToImportRow), `meter_export_${stamp}.xlsx`);
        } catch (err: any) {
            console.error(err);
            notify(err.response?.data?.message || t('ส่งออกข้อมูลล้มเหลว', 'Export failed'));
        } finally {
            setExporting(false);
        }
    };

    const handlePrintAllQrs = async () => {
        setLoading(true);
        try {
            const params: any = { limit: 9999 };
            if (filterMeterTypeId) params.meterTypeId = filterMeterTypeId;
            if (filterSiteId) params.siteId = filterSiteId;
            if (filterBuildingId) params.buildingId = filterBuildingId;
            if (filterZoneId) params.zoneId = filterZoneId;

            const res = await metersApi.getAll(params);
            const allMeters = res.data.data || [];

            if (allMeters.length === 0) {
                notify(t('ไม่มีข้อมูลมิเตอร์', 'No meter data found'));
                return;
            }

            const printWindow = window.open('', '_blank');
            if (!printWindow) {
                notify(t('กรุณาอนุญาตให้แสดงหน้าต่างป๊อปอัพ', 'Please allow popups for this site'));
                return;
            }

            const cardsHtml = allMeters.map((m: any) => {
                const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(`${window.location.origin}/master/meters?manual_id=${m.meter_id}`)}`;
                return `
                    <div class="qr-card">
                        <img src="${qrUrl}" alt="QR ${m.meter_code}" />
                        <div class="meter-code">${m.meter_code || '—'}</div>
                    </div>
                `;
            }).join('');

            const pageHtml = `
                <!DOCTYPE html>
                <html>
                <head>
                    <meta charset="utf-8">
                    <title>${t('พิมพ์ QR Code ทั้งหมด', 'Print All QR Codes')}</title>
                    <style>
                        body {
                            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
                            margin: 20px;
                            background: #fff;
                            color: #333;
                        }
                        .no-print {
                            margin-bottom: 20px;
                            display: flex;
                            justify-content: flex-end;
                        }
                        .btn {
                            padding: 10px 20px;
                            font-size: 14px;
                            font-weight: 600;
                            border-radius: 4px;
                            border: 1px solid #10b981;
                            background: #10b981;
                            color: white;
                            cursor: pointer;
                            box-shadow: 0 2px 4px rgba(0,0,0,0.1);
                            transition: opacity 0.2s;
                        }
                        .btn:hover {
                            opacity: 0.9;
                        }
                        .qr-grid {
                            display: grid;
                            grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
                            gap: 20px;
                        }
                        .qr-card {
                            border: 1px solid #e1e4e8;
                            border-radius: 8px;
                            padding: 15px;
                            text-align: center;
                            background: #fff;
                            page-break-inside: avoid;
                            box-shadow: 0 1px 3px rgba(0,0,0,0.05);
                            display: flex;
                            flex-direction: column;
                            align-items: center;
                            justify-content: center;
                        }
                        .qr-card img {
                            width: 130px;
                            height: 130px;
                            margin-bottom: 10px;
                            display: block;
                        }
                        .meter-code {
                            font-family: ui-monospace, SFMono-Regular, SF Mono, Menlo, monospace;
                            font-size: 13px;
                            font-weight: 700;
                            color: #333;
                            word-break: break-all;
                        }
                        @media print {
                            .no-print {
                                display: none !important;
                            }
                            body {
                                margin: 0;
                            }
                            .qr-grid {
                                grid-template-columns: repeat(4, 1fr);
                                gap: 15px;
                            }
                            .qr-card {
                                border: 1px solid #ddd;
                                box-shadow: none;
                            }
                        }
                    </style>
                </head>
                <body>
                    <div class="no-print">
                        <button class="btn" onclick="window.print()">🖨️ ${t('สั่งพิมพ์', 'Print Page')}</button>
                    </div>
                    <div class="qr-grid">
                        ${cardsHtml}
                    </div>
                </body>
                </html>
            `;

            printWindow.document.write(pageHtml);
            printWindow.document.close();
        } catch (err) {
            console.error('Failed to print QR codes:', err);
            notify(t('ไม่สามารถดึงข้อมูลเพื่อพิมพ์ QR Code ได้', 'Failed to fetch QR codes'));
        }
        setLoading(false);
    };

    const handleShowData = () => {
        setFilterMeterTypeId(tempMeterTypeId);
        setFilterMeterSubTypeId(tempMeterSubTypeId);
        setFilterSiteId(tempSiteId);
        setFilterBuildingId(tempBuildingId);
        setFilterZoneId(tempZoneId);
        setPage(1);
    };

    const handleOpenManualFromHeader = async () => {
        setSaving(true);
        try {
            const res = await metersApi.getAll({ limit: 9999 });
            setAllMetersForSelect(res.data.data || []);
            setSelectedMeterForManual(null);
            setManualMeterSelectId('');
            const todayStr = new Date().toLocaleDateString('en-CA');
            setManualDateKeep(todayStr);
            setManualValue('0');
            setManualError('');
            setShowManualModal(true);
        } catch (err) {
            console.error(err);
            notify(t('ไม่สามารถโหลดข้อมูลมิเตอร์ได้', 'Failed to load meters'));
        }
        setSaving(false);
    };

    const handleSaveManual = async () => {
        if (!selectedMeterForManual) return;
        if (!manualDateKeep) {
            setManualError(t('กรุณากรอกวันที่ทำรายการ', 'Transaction Date is required'));
            return;
        }
        if (manualValue.trim() === '') {
            setManualError(t('กรุณากรอกค่าพลังงาน/ค่าวัด', 'Reading Value is required'));
            return;
        }

        // Validate max 3 decimal places
        const parts = manualValue.trim().split('.');
        if (parts.length > 1 && parts[1].length > 3) {
            setManualError(t('กรุณากรอกทศนิยมไม่เกิน 3 ตำแหน่งตามหน้ามิเตอร์จริง ห้ามปัดเศษ', 'Please enter at most 3 decimal places as read from the meter. Do NOT round.'));
            return;
        }

        const numVal = parseFloat(manualValue);
        if (isNaN(numVal) || numVal < 0) {
            setManualError(t('กรุณากรอกค่าตัวเลขที่ถูกต้อง (ไม่ติดลบ)', 'Please enter a valid non-negative number'));
            return;
        }

        // Check if value is less than previous reading
        const latestRecorded = recentReadings[0]?.value != null ? Number(recentReadings[0].value) : null;
        if (latestRecorded !== null) {
            const diff = numVal - latestRecorded;
            if (diff < 0 && diff >= -0.005) {
                const confirmMsg = language === 'th'
                    ? `⚠️ ค่าที่ป้อน (${numVal.toFixed(3)}) น้อยกว่าค่าบันทึกก่อนหน้า (${latestRecorded.toFixed(3)}) เล็กน้อย (${diff.toFixed(3)})\n\nอาจเกิดจากการปัดเศษ หากไม่มีการใช้ไฟหรือน้ำ แนะนำให้คีย์ค่าเท่ากับเดือนก่อนหน้า (${latestRecorded.toFixed(3)}) เพื่อป้องกันความผิดพลาดจากการลบค่า MAX\n\nต้องการยืนยันบันทึกค่านี้ใช่หรือไม่?`
                    : `⚠️ Entered value (${numVal.toFixed(3)}) is slightly less than previous reading (${latestRecorded.toFixed(3)}) by ${diff.toFixed(3)}.\n\nAre you sure you want to save?`;
                if (!(await confirm(confirmMsg))) {
                    return;
                }
            } else if (diff < -0.005) {
                const confirmMsg = language === 'th'
                    ? `🔄 ตรวจพบเลขมิเตอร์ (${numVal.toFixed(3)}) น้อยกว่าครั้งก่อนหน้า (${latestRecorded.toFixed(3)})\n\nเป็นการครบรอบมิเตอร์ (Rollover) หรือไม่?\nหากไม่ใช่ กรุณาตรวจสอบเลขหน้าปัดอีกครั้ง\n\nต้องการยืนยันบันทึกใช่หรือไม่?`
                    : `🔄 Entered reading (${numVal.toFixed(3)}) is less than previous (${latestRecorded.toFixed(3)}). Is this a meter rollover?\n\nConfirm to proceed?`;
                if (!(await confirm(confirmMsg))) {
                    return;
                }
            }
        }
        
        setManualSaving(true);
        setManualError('');
        try {
            const now = new Date();
            const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
            const isoDateTime = `${manualDateKeep}T${timeStr}`;

            await metersApi.addManualReading(selectedMeterForManual.meter_id, {
                dateKeep: isoDateTime,
                value: numVal,
            });
            setSuccessMsg(t('บันทึกข้อมูลสำเร็จ!', 'Data saved successfully!'));
            setShowManualModal(false);
            setSelectedMeterForManual(null);
            setRecentReadings([]);
        } catch (err: any) {
            setManualError(err.response?.data?.message || t('บันทึกข้อมูลล้มเหลว', 'Failed to save data'));
        }
        setManualSaving(false);
    };

    // ==========================================
    // IMPORT EXCEL LOGIC (Smart Multi-Sheet & Dynamic Header)
    // ==========================================
    const handleImportClick = () => {
        fileInputRef.current?.click();
    };

    const headerAliases: Record<string, string[]> = {
        no: ['no.', 'no', 'ลำดับ', 'ลำดับที่'],
        status: ['status', 'สถานะ'],
        circuit: ['circuit', 'วงจร'],
        siteName: ['site', 'ไซต์', 'โครงการ', 'project', 'site name', 'sitename'],
        siteEl: ['(site el)', 'site el', 'site_el', 'siteel', 'site-el'],
        building: ['building', 'อาคาร', 'ตึก'],
        floor: ['floor', 'ชั้น'],
        zone: ['zone', 'โซน', 'zone for chart'],
        roomCode: ['room code', 'รหัสห้อง', 'room_code', 'roomcode'],
        roomName: ['room name', 'ชื่อห้อง', 'room_name', 'roomname'],
        meterGroup: ['meter group', 'กลุ่มมิเตอร์', 'กลุ่ม', 'metergroup', 'group'],
        meterType: ['meter type', 'ประเภทมิเตอร์', 'ประเภท', 'type', 'metertype'],
        meterSubType: ['meter sub type', 'meter subtype', 'sub type', 'subtype', 'sub_type', 'meter_sub_type', 'ประเภทย่อย', 'ประเภทมิเตอร์ย่อย'],
        meterCode: ['meter code', 'รหัสมิเตอร์', 'code', 'metercode'],
        meterName: ['meter name', 'ชื่อมิเตอร์', 'name', 'metername'],
        meterModel: ['meter model', 'รุ่นมิเตอร์', 'รุ่น', 'model', 'metermodel'],
        maxKwh: ['max kwh', 'max_kwh', 'maxkwh', 'max value'],
        address: ['address', 'แอดเดรส', 'modbus address', 'modbus', 'addr'],
        subaddress: ['subaddress', 'sub address', 'sub_address'],
        phase: ['phase', 'เฟส'],
        loop: ['loop no.', 'loop no', 'loop', 'ลูป', 'loop_no'],
        ipAddress: ['ip address', 'ip', 'ไอพี', 'ip_address'],
        portNumber: ['port', 'port number', 'พอร์ต', 'port_number'],
        converter: ['converter', 'datalogger', 'ตัวแปลง', 'data logger'],
        multiply: ['multiply', 'multiplier', 'ตัวคูณ'],
        externalMeterId: ['meter id', 'meter_id', 'meterid'],
        ipConverter: ['ip converter', 'ip_converter', 'ipconverter'],
        leaseNumber: ['เลขที่สัญญา', 'lease number', 'lease no', 'lease_number', 'contract number', 'contract no'],
        vrNumber: ['vr number', 'vr no', 'vr_number', 'vrnumber'],
    };

    const parseSheetData = (sheet: any): ParsedMeter[] => {
        const rows: any[][] = XLSX.utils.sheet_to_json(sheet, { header: 1 });
        if (!rows || rows.length < 2) return [];

        let headerRowIdx = -1;
        const colMap: Record<string, number> = {};

        // Search first 10 rows for header row
        for (let rIdx = 0; rIdx < Math.min(10, rows.length); rIdx++) {
            const row = rows[rIdx];
            if (!Array.isArray(row)) continue;
            let matches = 0;
            const tempMap: Record<string, number> = {};
            const usedCols = new Set<number>();
            // Pass 1 = exact match, pass 2 = prefix match (exact always wins,
            // e.g. "IP Converter" must not override "IP Address")
            for (const exactOnly of [true, false]) {
                for (let cIdx = 0; cIdx < row.length; cIdx++) {
                    if (usedCols.has(cIdx)) continue;
                    const cell = row[cIdx];
                    if (cell == null || cell === '') continue;
                    const cellStr = String(cell).trim().toLowerCase();
                    for (const [key, aliases] of Object.entries(headerAliases)) {
                        if (key in tempMap) continue;
                        if (aliases.some(a => a === cellStr || (!exactOnly && cellStr.startsWith(a)))) {
                            tempMap[key] = cIdx;
                            usedCols.add(cIdx);
                            matches++;
                            break;
                        }
                    }
                }
            }
            if (matches >= 3) {
                headerRowIdx = rIdx;
                Object.assign(colMap, tempMap);
                break;
            }
        }

        const headerFound = headerRowIdx !== -1;
        if (headerRowIdx === -1) {
            headerRowIdx = 0;
        }
        // New (v2) columns: positional fallback only when no header row detected
        const v2Idx = (idx: number) => (headerFound ? undefined : idx);

        const parsed: ParsedMeter[] = [];
        for (let rIdx = headerRowIdx + 1; rIdx < rows.length; rIdx++) {
            const row = rows[rIdx];
            if (!Array.isArray(row) || !row.some(x => x != null && x !== '')) continue;

            const getVal = (key: string, fallbackIdx?: number) => {
                if (key in colMap) {
                    const c = colMap[key];
                    return c < row.length ? row[c] : null;
                }
                if (fallbackIdx != null && fallbackIdx < row.length) {
                    return row[fallbackIdx];
                }
                return null;
            };

            const addrVal = getVal('address', 2);
            const siteElVal = getVal('siteEl', 4);
            const meterModelVal = getVal('meterModel', 14);
            const roomNameVal = getVal('roomName', 9);

            // Skip row if no essential meter identifying fields
            if (addrVal == null && siteElVal == null && meterModelVal == null && roomNameVal == null) {
                continue;
            }
            // Skip placeholder rows (e.g. spare "5001_31_PM3" with no code / name / room)
            const hasText = (v: any) => v != null && String(v).trim() !== '';
            if (!hasText(getVal('meterCode', 12)) && !hasText(getVal('meterName', 13)) && !hasText(roomNameVal) && !hasText(getVal('roomCode', 8))) {
                continue;
            }

            parsed.push({
                no: getVal('no', 0),
                status: getVal('status', 1) ? String(getVal('status', 1)) : '',
                circuit: getVal('circuit', 2) ? String(getVal('circuit', 2)).trim() : '',
                siteName: getVal('siteName', 3) ? String(getVal('siteName', 3)).trim() : '',
                siteEl: getVal('siteEl', 4),
                building: getVal('building', 5) ? String(getVal('building', 5)).trim() : '',
                floor: getVal('floor', 6) != null && getVal('floor', 6) !== '' ? Number(getVal('floor', 6)) : null,
                zone: getVal('zone', 7) ? String(getVal('zone', 7)).trim() : '',
                roomCode: getVal('roomCode', 8) ? String(getVal('roomCode', 8)).trim() : '',
                roomName: getVal('roomName', 9) ? String(getVal('roomName', 9)).trim() : '',
                meterGroup: getVal('meterGroup', 10) ? String(getVal('meterGroup', 10)).trim() : '',
                meterType: getVal('meterType', 11) ? String(getVal('meterType', 11)).trim() : 'ELE',
                // Optional "Meter Sub Type" column (header match only, no positional fallback)
                meterSubType: getVal('meterSubType') ? String(getVal('meterSubType')).trim() : '',
                meterCode: getVal('meterCode', 12) ? String(getVal('meterCode', 12)).trim() : '',
                meterName: getVal('meterName', 13) ? String(getVal('meterName', 13)).trim() : '',
                meterModel: getVal('meterModel', 14) ? String(getVal('meterModel', 14)).trim() : '',
                maxKwh: getVal('maxKwh', 15) != null && getVal('maxKwh', 15) !== '' ? Number(getVal('maxKwh', 15)) : null,
                address: addrVal != null ? String(addrVal).trim() : '',
                subaddress: getVal('subaddress', 17) != null && getVal('subaddress', 17) !== '' ? Number(getVal('subaddress', 17)) : null,
                phase: getVal('phase', 18) != null ? String(getVal('phase', 18)).trim() : null,
                loop: getVal('loop', 19) != null && getVal('loop', 19) !== '' ? Number(getVal('loop', 19)) : null,
                ipAddress: getVal('ipAddress', 20) ? String(getVal('ipAddress', 20)).trim() : '',
                portNumber: getVal('portNumber', 21) != null && getVal('portNumber', 21) !== '' ? Number(getVal('portNumber', 21)) : null,
                converter: getVal('converter', 22) ? String(getVal('converter', 22)).trim() : '',
                multiply: getVal('multiply', v2Idx(23)) != null && getVal('multiply', v2Idx(23)) !== '' && !isNaN(Number(getVal('multiply', v2Idx(23)))) ? Number(getVal('multiply', v2Idx(23))) : null,
                externalMeterId: getVal('externalMeterId', v2Idx(24)) != null ? String(getVal('externalMeterId', v2Idx(24))).trim() : '',
                ipConverter: getVal('ipConverter', v2Idx(25)) ? String(getVal('ipConverter', v2Idx(25))).trim() : '',
                leaseNumber: getVal('leaseNumber') != null ? String(getVal('leaseNumber')).trim() : '',
                vrNumber: getVal('vrNumber') != null ? String(getVal('vrNumber')).trim() : '',
            });
        }

        return parsed;
    };

    const parseExcelFile = (file: File) => {
        const reader = new FileReader();
        reader.onload = (e) => {
            try {
                const data = new Uint8Array(e.target?.result as ArrayBuffer);
                const workbook = XLSX.read(data, { type: 'array' });
                setCurrentWorkbook(workbook);
                setAvailableSheets(workbook.SheetNames);

                // Find candidate sheet (exclude 'Summary' and 'Data logger' if other customer sheets exist)
                const candidateSheets = workbook.SheetNames.filter(
                    (s: string) => !['summary', 'data logger', 'datalogger', 'sensor list'].includes(s.trim().toLowerCase())
                );
                const initialSheet = candidateSheets.length > 0 ? candidateSheets[0] : workbook.SheetNames[0];
                setSelectedSheet(initialSheet);

                const sheet = workbook.Sheets[initialSheet];
                const parsed = parseSheetData(sheet);

                if (parsed.length === 0) {
                    notify(t('ไม่พบข้อมูลมิเตอร์ใน Sheet นี้ กรุณาเลือก Sheet ที่ต้องการ', 'No meter data found in this sheet. Please select a sheet.'));
                }

                setParsedMeters(parsed);
                setImportFileName(file.name);
                setShowImportPreview(true);
            } catch (err) {
                console.error(err);
                notify(t('ไม่สามารถอ่านไฟล์ Excel ได้', 'Failed to read Excel file'));
            }
        };
        reader.readAsArrayBuffer(file);
    };

    const handleSheetSelect = (sheetName: string) => {
        if (!currentWorkbook || !currentWorkbook.Sheets[sheetName]) return;
        setSelectedSheet(sheetName);
        const sheet = currentWorkbook.Sheets[sheetName];
        const parsed = parseSheetData(sheet);
        setParsedMeters(parsed);
    };

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) {
            parseExcelFile(file);
        }
        // Reset file input so same file can be selected again
        e.target.value = '';
    };

    const handleConfirmImport = async () => {
        setImporting(true);
        try {
            const res = await metersApi.importMeters(parsedMeters);
            setImportResult(res.data.data);
            setShowImportPreview(false);
            setShowImportResult(true);
            fetchData();
            fetchLookups();
        } catch (err: any) {
            notify(err.response?.data?.message || t('นำเข้าข้อมูลล้มเหลว', 'Import failed'));
        }
        setImporting(false);
    };

    // Import summary stats
    const importSummary = {
        total: parsedMeters.length,
        sites: [...new Set(parsedMeters.map(m => m.siteName).filter(Boolean))],
        buildings: [...new Set(parsedMeters.map(m => m.building).filter(Boolean))],
        zones: [...new Set(parsedMeters.map(m => m.zone).filter(Boolean))],
        meterTypes: [...new Set(parsedMeters.map(m => m.meterType).filter(Boolean))],
        meterModels: [...new Set(parsedMeters.map(m => m.meterModel || m.meterName).filter(Boolean))],
        loops: [...new Set(parsedMeters.map(m => m.loop).filter(v => v !== null))],
    };

    const columns = [
        { key: 'meter_code', title: t('รหัส', 'Code') },
        { key: 'meter_name', title: t('ชื่อมิเตอร์', 'Meter Name') },
        {
            key: 'lease_number',
            title: t('เลขที่สัญญา (Lease No.)', 'Lease No.'),
            render: (v: string) => v ? <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 700, color: C.accent }}>{v}</span> : <span style={{ color: C.sub }}>—</span>,
        },
        {
            key: 'vr_number',
            title: t('VR Number', 'VR Number'),
            render: (v: string) => v ? <span style={{ fontSize: 12 }}>{v}</span> : <span style={{ color: C.sub }}>—</span>,
        },
        { key: 'address', title: t('Address', 'Address') },
        {
            key: 'site_name',
            title: t('ไซต์', 'Site'),
            render: (_: any, row: any) => (language === 'en' ? (row.site_name_en || row.site_name) : (row.site_name_th || row.site_name)) || '—',
        },
        {
            key: 'building_name',
            title: t('อาคาร', 'Building'),
            render: (_: any, row: any) => (language === 'en' ? (row.building_name_en || row.building_name) : (row.building_name_th || row.building_name)) || '—',
        },
        { key: 'zone_name', title: t('โซน', 'Zone') },
        { key: 'meter_type_name', title: t('ประเภท', 'Type'), render: (_: any, row: any) => row.meter_type_name || '—' },
        {
            key: 'sub_type_name',
            title: t('ประเภทย่อย', 'Sub Type'),
            render: (_: any, row: any) => {
                const st = String(row.sub_type_name || '').trim();
                if (!st) return '—';
                const upper = st.toUpperCase();
                const isMdb = upper.includes('MDB');
                const isDb = upper === 'DB' || upper.startsWith('DB ') || upper.startsWith('DB-');
                const bg = isMdb ? '#ffedd5' : isDb ? '#dcfce7' : '#fef9c3';
                const fg = isMdb ? '#c2410c' : isDb ? '#15803d' : '#854d0e';
                const border = isMdb ? '#fdba74' : isDb ? '#86efac' : '#fde047';
                return (
                    <span
                        title={isDb ? t('มิเตอร์ DB (ตู้กระจายไฟย่อย) จะไม่ถูกนับรวมกำลังไฟซ้ำซ้อนระหว่าง MDB กับ ELE, kWh', 'DB Meter (Sub-main) is excluded from total power aggregation between MDB and ELE/kWh') : undefined}
                        style={{
                            fontFamily: MONO,
                            fontSize: 11,
                            fontWeight: 700,
                            padding: '2px 7px',
                            borderRadius: 4,
                            background: bg,
                            color: fg,
                            border: `1px solid ${border}`,
                            display: 'inline-block',
                        }}
                    >
                        {st}
                    </span>
                );
            },
        },
        {
            key: 'meter_brand_name', title: t('รุ่น', 'Model'),
            render: (v: string) => v ? <span className="badge badge-info">{v}</span> : '—',
        },
        { key: 'ip_address', title: 'IP', render: (v: string) => v ? <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{v}</span> : '—' },
        { key: 'port_number', title: t('พอร์ต', 'Port') },
        { key: 'room_code', title: t('รหัสห้อง', 'Room Code') },
        { key: 'room_name', title: t('ชื่อห้อง', 'Room Name') },
        { key: 'phase', title: t('เฟส', 'Phase') },
        { key: 'circuit', title: t('วงจร', 'Circuit') },
        { key: 'floor', title: t('ชั้น', 'Floor') },
        {
            key: 'is_active', title: t('สถานะ', 'Status'),
            render: (v: boolean) => <span className={`badge ${v ? 'badge-success' : 'badge-danger'}`}>{v ? t('ใช้งาน', 'Active') : t('ไม่ใช้งาน', 'Inactive')}</span>,
        },
        {
            key: 'actions', title: t('จัดการ', 'Actions'),
            render: (_: any, row: any) => (
                <div className="table-actions" style={{ display: 'flex', gap: 4 }}>
                    <button className="btn btn-outline btn-sm" onClick={() => handleOpenQrModal(row)} title={t('แสดง QR Code สำหรับบันทึกข้อมูล', 'Show QR Code')}>📷 {t('QR Code', 'QR')}</button>
                    {user?.role !== 'viewer' && <button className="btn btn-outline btn-sm" onClick={() => handleOpenManualModal(row)} title={t('บันทึกข้อมูลแบบ Manual', 'Manual Entry')}>📝 {t('บันทึกข้อมูล', 'Manual')}</button>}
                    {user?.role === 'admin' && <button className="btn btn-primary btn-sm" onClick={() => handleEdit(row)}>✏️ {t('แก้ไข', 'Edit')}</button>}
                    {user?.role === 'admin' && <button className="btn btn-danger btn-sm" onClick={() => handleDeleteClick(row)}>🗑️ {t('ลบ', 'Delete')}</button>}
                </div>
            ),
        },
    ];

    // Preview columns for import
    const previewColumns = [
        { label: '#', width: '35px' },
        { label: t('รหัส', 'Code'), width: 'auto' },
        { label: t('ชื่อมิเตอร์', 'Name'), width: 'auto' },
        { label: t('ไซต์', 'Site'), width: 'auto' },
        { label: t('Site EL', 'Site EL'), width: 'auto' },
        { label: t('อาคาร', 'Building'), width: 'auto' },
        { label: t('ชั้น', 'Floor'), width: '45px' },
        { label: t('โซน', 'Zone'), width: 'auto' },
        { label: t('ห้อง', 'Room'), width: 'auto' },
        { label: t('กลุ่ม', 'Group'), width: 'auto' },
        { label: t('ประเภท', 'Type'), width: 'auto' },
        { label: t('รุ่น', 'Model'), width: 'auto' },
        { label: t('Address', 'Address'), width: '55px' },
        { label: t('เฟส', 'Phase'), width: '45px' },
        { label: t('Loop', 'Loop'), width: '45px' },
        { label: t('Converter', 'Converter'), width: 'auto' },
    ];

    return (
        <div>
            {successMsg && <div className="toast-success">✅ {successMsg}</div>}

            {/* Hidden file input */}
            <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls"
                style={{ display: 'none' }}
                onChange={handleFileChange}
            />

            <h2 style={{ fontFamily: MONO, fontSize: '13px', fontWeight: 700, letterSpacing: '1px', color: C.ink, margin: '10px 0 16px 0', textTransform: 'uppercase' }}>{t('มิเตอร์', 'Meters')}</h2>

            {/* License Meter Quota Banner */}
            {licenseStatus && (
                <div style={{
                    background: C.panel,
                    border: `1px solid ${licenseStatus.usagePercentage >= 100 ? '#fca5a5' : licenseStatus.usagePercentage >= 80 ? '#fde68a' : C.line}`,
                    padding: '10px 16px',
                    marginBottom: 12,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 12,
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: MONO, fontSize: '11px', fontWeight: 700, color: C.ink, letterSpacing: '0.5px' }}>
                            🛡️ {t('โควตามิเตอร์', 'METER QUOTA')}:
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{
                                fontFamily: MONO,
                                fontSize: '13px',
                                fontWeight: 800,
                                color: licenseStatus.usagePercentage >= 100 ? '#dc2626' : licenseStatus.usagePercentage >= 80 ? '#d97706' : '#059669'
                            }}>
                                {licenseStatus.usedMeters} / {licenseStatus.maxMeters} {t('ตัว', 'Meters')}
                            </span>
                            <span style={{ fontFamily: MONO, fontSize: '11px', color: C.sub }}>
                                ({licenseStatus.usagePercentage}%)
                            </span>
                        </div>
                        {/* Progress Bar */}
                        <div style={{ width: 140, height: 8, background: C.bar, borderRadius: 4, overflow: 'hidden' }}>
                            <div style={{
                                width: `${licenseStatus.usagePercentage}%`,
                                height: '100%',
                                background: licenseStatus.usagePercentage >= 100 ? '#ef4444' : licenseStatus.usagePercentage >= 80 ? '#f59e0b' : '#10b981',
                                transition: 'width 0.3s ease'
                            }} />
                        </div>
                        <span style={{ fontFamily: MONO, fontSize: '10.5px', color: C.sub }}>
                            {t('คงเหลือ', 'Remaining')}: <strong>{licenseStatus.remainingMeters}</strong> {t('ตัว', 'meters')}
                        </span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        {licenseStatus.expiryDate && (
                            <span style={{ fontFamily: MONO, fontSize: '10.5px', color: (licenseStatus.daysRemaining ?? 0) < 30 ? '#dc2626' : C.sub }}>
                                ⏳ {licenseStatus.daysRemaining !== null ? `${licenseStatus.daysRemaining} ${t('วัน', 'days')}` : ''}
                            </span>
                        )}
                        {user?.role === 'admin' && (
                            <button
                                onClick={() => navigate('/settings/license')}
                                style={{
                                    fontFamily: MONO,
                                    fontSize: '10px',
                                    fontWeight: 700,
                                    padding: '4px 10px',
                                    background: C.panel2,
                                    color: C.accent,
                                    border: `1px solid ${C.line}`,
                                    cursor: 'pointer',
                                    textTransform: 'uppercase',
                                    borderRadius: 2
                                }}
                            >
                                🔑 {t('จัดการ License', 'Manage License')}
                            </button>
                        )}
                    </div>
                </div>
            )}

            {/* Filter Bar Panel */}
            <div style={{
                background: C.panel,
                border: `1px solid ${C.line}`,
                padding: '12px 16px',
                borderRadius: 0,
                marginBottom: 12,
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 12
            }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <label style={{ fontFamily: MONO, fontWeight: 700, fontSize: '10.5px', color: C.sub, letterSpacing: '0.5px', textTransform: 'uppercase' }}>{t('ประเภท', 'TYPE')}</label>
                    <select
                        style={{ fontFamily: MONO, fontSize: '12px', padding: '5px 8px', background: C.panel, color: C.ink, border: `1px solid ${C.line}`, borderRadius: 0, minWidth: 120 }}
                        value={tempMeterTypeId}
                        onChange={e => { setTempMeterTypeId(e.target.value); setTempMeterSubTypeId(''); }}
                    >
                        <option value="">— {t('ทั้งหมด', 'ALL')} —</option>
                        {types.map(t => <option key={t.meter_type_id} value={t.meter_type_id}>{t.meter_type_name}</option>)}
                    </select>

                    <label style={{ fontFamily: MONO, fontWeight: 700, fontSize: '10.5px', color: C.sub, letterSpacing: '0.5px', textTransform: 'uppercase', marginLeft: 4 }}>{t('ประเภทย่อย', 'SUB TYPE')}</label>
                    <select
                        style={{ fontFamily: MONO, fontSize: '12px', padding: '5px 8px', background: C.panel, color: C.ink, border: `1px solid ${C.line}`, borderRadius: 0, minWidth: 120 }}
                        value={tempMeterSubTypeId}
                        onChange={e => setTempMeterSubTypeId(e.target.value)}
                    >
                        <option value="">— {t('ทั้งหมด', 'ALL')} —</option>
                        {(tempMeterTypeId
                            ? (types.find((t: any) => t.meter_type_id === parseInt(tempMeterTypeId))?.sub_types || [])
                            : types.flatMap((t: any) => (t.sub_types || []).map((st: any) => ({ ...st, parentName: t.meter_type_name })))
                        ).map((st: any) => (
                            <option key={st.meter_sub_type_id} value={st.meter_sub_type_id}>
                                {tempMeterTypeId ? st.sub_type_name : `${st.parentName} — ${st.sub_type_name}`}
                            </option>
                        ))}
                    </select>
                </div>

                <div style={{ width: 1, height: 24, background: C.line }} />

                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <label style={{ fontFamily: MONO, fontWeight: 700, fontSize: '10.5px', color: C.sub, letterSpacing: '0.5px', textTransform: 'uppercase' }}>{t('สถานที่', 'LOCATION')}</label>
                    <select
                        style={{ fontFamily: MONO, fontSize: '12px', padding: '5px 8px', background: C.panel, color: C.ink, border: `1px solid ${C.line}`, borderRadius: 0, minWidth: 120 }}
                        value={tempSiteId}
                        onChange={e => { setTempSiteId(e.target.value); setTempBuildingId(''); setTempZoneId(''); }}
                    >
                        <option value="">{t('ทุกไซต์', 'All Site')}</option>
                        {sites.map(s => <option key={s.site_id} value={s.site_id}>{language === 'en' ? (s.site_name_en || s.site_name) : (s.site_name_th || s.site_name)}</option>)}
                    </select>

                    <select
                        style={{ fontFamily: MONO, fontSize: '12px', padding: '5px 8px', background: C.panel, color: C.ink, border: `1px solid ${C.line}`, borderRadius: 0, minWidth: 120 }}
                        value={tempBuildingId}
                        onChange={e => { setTempBuildingId(e.target.value); setTempZoneId(''); }}
                    >
                        <option value="">{t('ทุกอาคาร', 'All Building')}</option>
                        {filteredFilterBuildings.map(b => <option key={b.building_id} value={b.building_id}>{language === 'en' ? (b.building_name_en || b.building_name) : (b.building_name_th || b.building_name)}</option>)}
                    </select>

                    <select
                        style={{ fontFamily: MONO, fontSize: '12px', padding: '5px 8px', background: C.panel, color: C.ink, border: `1px solid ${C.line}`, borderRadius: 0, minWidth: 120 }}
                        value={tempZoneId}
                        onChange={e => setTempZoneId(e.target.value)}
                    >
                        <option value="">{t('ทุกโซน', 'All Zone')}</option>
                        {filteredFilterZones.map(z => <option key={z.zone_id} value={z.zone_id}>{z.zone_name}</option>)}
                    </select>
                </div>

                <button
                    onClick={handleShowData}
                    style={{
                        fontFamily: MONO,
                        fontSize: '11px',
                        fontWeight: 700,
                        letterSpacing: '1px',
                        padding: '7px 14px',
                        background: C.accent,
                        color: '#fff',
                        border: 'none',
                        borderRadius: 0,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        textTransform: 'uppercase'
                    }}
                >
                    ▶ {t('แสดงข้อมูล', 'SHOW DATA')}
                </button>
            </div>

            {/* Actions Bar Panel */}
            <DataTable
                title={t('มิเตอร์', 'Meters')}
                columns={columns}
                data={data}
                total={total}
                page={page}
                limit={limit}
                loading={loading}
                onPageChange={setPage}
                onLimitChange={(l) => { setLimit(l); setPage(1); }}
                onSearch={setSearchInput}
                onCreate={user?.role === 'admin' ? handleCreate : undefined}
                createLabel={t('เพิ่มมิเตอร์', 'Add Meter')}
                headerActions={
                    <>
                        <button
                            onClick={() => {
                                const sampleRows = [
                                    [
                                        1, 'Auto', 'Main MDB', 'Wanwanach Bakery', '5001_1_PM3-THD', 'Building A', '1', 'Production',
                                        'R-101', 'Main Pump Room', 'ส่วนกลาง', 'Power', 'MDB', 'MTR-001', 'Main Production Meter',
                                        'MPR-45S', 5000, 1, 1, '3P4W', 1,
                                        '192.168.1.100', 502, 'EL-300E(10)', 1, '4900000001', 'site.ddns.net',
                                        null, null, null, null
                                    ],
                                    [
                                        2, 'Auto', 'Sub Meter', 'Wanwanach Bakery', '5001_2_PM3', 'Building A', '1', 'Kitchen',
                                        'R-102', 'Oven Area', 'Kitchen Group', 'Power', 'ELE', 'MTR-002', 'Oven Meter 1',
                                        'PM5110', 2000, 2, 2, '3P4W', 1,
                                        '192.168.1.100', 502, 'EL-300E(10)', 1, '4900000002', 'site.ddns.net',
                                        'L-2026-001', 'VR-0001', null, null
                                    ],
                                    [
                                        3, 'Manual', 'Water Main', 'Wanwanach Bakery', '', 'Building A', '1', 'Outdoor',
                                        'W-001', 'Water Supply Tank', 'Utilities', 'Water', 'MAIN', 'WAT-001', 'Main Water Meter',
                                        'WaterFlow-50', 500, null, null, '1P2W', 1,
                                        '', null, '', 1, '', '',
                                        null, null, null, null
                                    ]
                                ];
                                writeMeterImportWorkbook(sampleRows, 'meter_import_template.xlsx', { withGuide: true });
                            }}
                            style={{
                                fontFamily: MONO, fontSize: '10px', fontWeight: 700, letterSpacing: '0.5px',
                                padding: '6px 10px', background: C.panel, color: C.sub,
                                border: `1px solid ${C.line}`, borderRadius: 0, cursor: 'pointer',
                                display: 'flex', alignItems: 'center', gap: 4, textTransform: 'uppercase' as const
                            }}
                        >
                            ↓ {t('แบบฟอร์ม', 'TEMPLATE')}
                        </button>
                        <button
                            onClick={handleImportClick}
                            hidden={user?.role !== 'admin'}
                            style={{
                                fontFamily: MONO, fontSize: '10px', fontWeight: 700, letterSpacing: '0.5px',
                                padding: '6px 10px', background: C.infoBg,
                                color: theme === 'dark' ? '#0E1116' : '#fff',
                                border: 'none', borderRadius: 0, cursor: 'pointer',
                                display: 'flex', alignItems: 'center', gap: 4, textTransform: 'uppercase' as const
                            }}
                        >
                            ↑ {t('นำเข้า', 'IMPORT')}
                        </button>
                        <button
                            onClick={handleExportMeters}
                            disabled={exporting}
                            title={t('ส่งออกรายการมิเตอร์ (ตามตัวกรองปัจจุบัน) ในรูปแบบเดียวกับไฟล์ Import', 'Export meters (current filters) in the Meter Import format')}
                            style={{
                                fontFamily: MONO, fontSize: '10px', fontWeight: 700, letterSpacing: '0.5px',
                                padding: '6px 10px', background: C.panel, color: C.sub,
                                border: `1px solid ${C.line}`, borderRadius: 0, cursor: exporting ? 'wait' : 'pointer',
                                opacity: exporting ? 0.6 : 1,
                                display: 'flex', alignItems: 'center', gap: 4, textTransform: 'uppercase' as const
                            }}
                        >
                            ⇩ {exporting ? t('กำลังส่งออก...', 'EXPORTING...') : t('ส่งออก', 'EXPORT')}
                        </button>
                        <button
                            onClick={handlePrintAllQrs}
                            style={{
                                fontFamily: MONO, fontSize: '10px', fontWeight: 700, letterSpacing: '0.5px',
                                padding: '6px 10px', background: C.darkBg,
                                color: theme === 'dark' ? C.ink : '#fff',
                                border: `1px solid ${C.line}`, borderRadius: 0, cursor: 'pointer',
                                display: 'flex', alignItems: 'center', gap: 4, textTransform: 'uppercase' as const
                            }}
                        >
                            ▣ {t('แสดง QR', 'SHOW QR')}
                        </button>
                        <button
                            onClick={handleOpenManualFromHeader}
                            hidden={user?.role === 'viewer'}
                            style={{
                                fontFamily: MONO, fontSize: '10px', fontWeight: 700, letterSpacing: '0.5px',
                                padding: '6px 10px', background: C.warnBg,
                                color: theme === 'dark' ? '#0E1116' : '#fff',
                                border: 'none', borderRadius: 0, cursor: 'pointer',
                                display: 'flex', alignItems: 'center', gap: 4, textTransform: 'uppercase' as const
                            }}
                        >
                            ✎ {t('บันทึกข้อมูล', 'ADD MANUAL')}
                        </button>
                    </>
                }
            />

            {/* Create/Edit Modal — larger size */}
            <Modal isOpen={showModal} onClose={() => setShowModal(false)} title={editId ? t('แก้ไขมิเตอร์', 'Edit Meter') : t('เพิ่มมิเตอร์ใหม่', 'Add New Meter')} size="lg"
                footer={<div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}><button className="btn btn-outline" onClick={() => setShowModal(false)} disabled={saving}>{t('ยกเลิก', 'Cancel')}</button><button className="btn btn-primary" onClick={handleSave} disabled={saving}>{saving ? t('กำลังบันทึก...', 'Saving...') : editId ? t('อัปเดต', 'Update') : t('สร้าง', 'Create')}</button></div>}
            >
                {formError && <div className="form-error-banner">{formError}</div>}

                {/* Basic Info */}
                <div style={{ marginBottom: 8, fontFamily: MONO, fontWeight: 700, fontSize: '10.5px', color: C.accent, textTransform: 'uppercase', letterSpacing: '1px' }}>{t('ข้อมูลพื้นฐาน', 'BASIC INFORMATION')}</div>
                <div className="form-row">
                    <div className="form-group">
                        <label className="form-label">{t('รหัสมิเตอร์', 'Meter Code')} <span style={{ color: 'var(--danger)' }}>*</span></label>
                        <input type="text" className="form-control" placeholder={t('เช่น MTR-001', 'e.g. MTR-001')} value={form.meterCode} onChange={e => setForm({ ...form, meterCode: e.target.value })} autoFocus />
                    </div>
                    <div className="form-group">
                        <label className="form-label">{t('ชื่อมิเตอร์', 'Meter Name')} <span style={{ color: 'var(--danger)' }}>*</span></label>
                        <input type="text" className="form-control" placeholder={t('เช่น มิเตอร์ไฟฟ้าหลัก', 'e.g. Main Electricity Meter')} value={form.meterName} onChange={e => setForm({ ...form, meterName: e.target.value })} />
                    </div>
                </div>

                <div className="form-row">
                    <div className="form-group">
                        <label className="form-label">{t('ประเภทมิเตอร์', 'Meter Type')}</label>
                        <select className="form-control" value={form.meterTypeId} onChange={e => { setForm({ ...form, meterTypeId: e.target.value, meterSubTypeId: '' }); }}>
                            <option value="">— {t('เลือก', 'Select')} —</option>
                            {types.map(t => <option key={t.meter_type_id} value={t.meter_type_id}>{t.meter_type_name}</option>)}
                        </select>
                    </div>
                    <div className="form-group">
                        <label className="form-label">{t('ประเภทย่อย (Meter Subtype)', 'Sub Type')}</label>
                        <select className="form-control" value={form.meterSubTypeId} onChange={e => setForm({ ...form, meterSubTypeId: e.target.value })}>
                            <option value="">— {t('เลือก', 'Select')} —</option>
                            {(types.find((t: any) => t.meter_type_id === parseInt(form.meterTypeId))?.sub_types || []).map((st: any) => {
                                const nameUpper = String(st.sub_type_name || '').trim().toUpperCase();
                                const desc = nameUpper === 'MDB'
                                    ? ` (${t('ตู้เมนหลัก Main MDB', 'Main MDB')})`
                                    : nameUpper === 'DB'
                                        ? ` (${t('ตู้กระจายไฟย่อย — ไม่นับรวมซ้ำกับ MDB / ELE, kWh', 'Sub-main DB — Excluded from sum')})`
                                        : nameUpper === 'ELE'
                                            ? ` (${t('มิเตอร์ไฟฟ้าปลายทาง Power Meter', 'End-user Power Meter')})`
                                            : nameUpper === 'KWH'
                                                ? ` (${t('มิเตอร์วัดหน่วยไฟฟ้าปลายทาง kWh Meter', 'End-user kWh Meter')})`
                                                : '';
                                return (
                                    <option key={st.meter_sub_type_id} value={st.meter_sub_type_id}>
                                        {st.sub_type_name}{desc}
                                    </option>
                                );
                            })}
                        </select>
                    </div>
                </div>
                {(() => {
                    const selectedSub = (types.find((t: any) => t.meter_type_id === parseInt(form.meterTypeId))?.sub_types || [])
                        .find((st: any) => st.meter_sub_type_id === parseInt(form.meterSubTypeId));
                    const subName = String(selectedSub?.sub_type_name || '').trim().toUpperCase();
                    if (subName === 'DB' || subName.startsWith('DB ') || subName.startsWith('DB-')) {
                        return (
                            <div style={{ fontSize: 12, color: '#15803d', background: '#dcfce7', border: '1px solid #86efac', borderRadius: 4, padding: '7px 10px', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
                                <Info size={14} style={{ flexShrink: 0 }} />
                                <span>
                                    {t(
                                        'มิเตอร์ประเภทย่อย DB (Distribution Board) อยู่คั่นกลางระหว่าง MDB กับ ELE, kWh ระบบจะไม่นำค่าของ DB มานับรวมกำลังไฟ (kW) หรือหน่วยไฟฟ้า (kWh) ซ้ำซ้อน',
                                        'DB (Distribution Board) meters sit between MDB and ELE/kWh and are excluded from total power/energy aggregation to prevent double-counting.'
                                    )}
                                </span>
                            </div>
                        );
                    }
                    return null;
                })()}

                <div className="form-row">
                    <div className="form-group">
                        <label className="form-label">{t('รุ่น', 'Model')}</label>
                        <select className="form-control" value={form.meterBrandId} onChange={e => setForm({ ...form, meterBrandId: e.target.value })}>
                            <option value="">— {t('เลือก', 'Select')} —</option>
                            {brands.map(b => <option key={b.meter_brand_id} value={b.meter_brand_id}>{b.meter_brand_name}{b.model_name ? ` — ${b.model_name}` : ''}</option>)}
                        </select>
                    </div>
                </div>

                {/* ข้อมูลสัญญาเช่าและ VR Number (Lease & VR Info) */}
                <div style={{ marginBottom: 8, marginTop: 8, fontFamily: MONO, fontWeight: 700, fontSize: '10.5px', color: C.accent, textTransform: 'uppercase', letterSpacing: '1px' }}>
                    {t('ข้อมูลสัญญาเช่าและ VR Number', 'LEASE & VR INFO')}
                </div>
                <div className="form-row">
                    <div className="form-group">
                        <label className="form-label">
                            {t('เลขที่สัญญา (Lease Number)', 'Lease Number')}
                            <span style={{ fontSize: 11, color: C.sub, marginLeft: 6 }}>({t('สำหรับรายงานสรุปมิเตอร์', 'For Meter Readings Report')})</span>
                        </label>
                        <input
                            type="text"
                            className="form-control"
                            placeholder={t('เช่น CYA041-2025-0062 หรือ CYA041-สัญญา A2-250301-0009', 'e.g. CYA041-2025-0062')}
                            maxLength={100}
                            value={form.leaseNumber}
                            onChange={e => setForm({ ...form, leaseNumber: e.target.value })}
                        />
                    </div>
                    <div className="form-group">
                        <label className="form-label">
                            {t('VR Number / ชื่อห้องหรือผู้เช่า', 'VR Number')}
                            <span style={{ fontSize: 11, color: C.sub, marginLeft: 6 }}>({t('เช่น CYA041-1101-W20-ชื่อผู้เช่า', 'e.g. CYA041-1101-W20-Tenant')})</span>
                        </label>
                        <input
                            type="text"
                            className="form-control"
                            placeholder={t('เช่น CYA041-1101 (STU)-W20-สิทธิ', 'e.g. CYA041-1101 (STU)-W20-สิทธิ')}
                            maxLength={150}
                            value={form.vrNumber}
                            onChange={e => setForm({ ...form, vrNumber: e.target.value })}
                        />
                    </div>
                </div>

                {/* Location */}
                <div style={{ marginBottom: 8, marginTop: 8, fontFamily: MONO, fontWeight: 700, fontSize: '10.5px', color: C.accent, textTransform: 'uppercase', letterSpacing: '1px' }}>{t('สถานที่', 'LOCATION')}</div>
                <div className="form-row">
                    <div className="form-group">
                        <label className="form-label">{t('ไซต์', 'Site')}</label>
                        <select className="form-control" value={form.siteId} onChange={e => setForm({ ...form, siteId: e.target.value, buildingId: '' })}>
                            <option value="">— {t('เลือก', 'Select')} —</option>
                            {sites.map(s => <option key={s.site_id} value={s.site_id}>{language === 'en' ? (s.site_name_en || s.site_name) : (s.site_name_th || s.site_name)}</option>)}
                        </select>
                    </div>
                    <div className="form-group">
                        <label className="form-label">{t('อาคาร', 'Building')}</label>
                        <select className="form-control" value={form.buildingId} onChange={e => setForm({ ...form, buildingId: e.target.value })}>
                            <option value="">— {t('เลือก', 'Select')} —</option>
                            {filteredBuildings.map(b => <option key={b.building_id} value={b.building_id}>{language === 'en' ? (b.building_name_en || b.building_name) : (b.building_name_th || b.building_name)}</option>)}
                        </select>
                    </div>
                </div>
                <div className="form-row">
                    <div className="form-group">
                        <label className="form-label">{t('โซน', 'Zone')}</label>
                        <select className="form-control" value={form.zoneId} onChange={e => setForm({ ...form, zoneId: e.target.value })}>
                            <option value="">— {t('เลือก', 'Select')} —</option>
                            {zones.map(z => <option key={z.zone_id} value={z.zone_id}>{z.zone_name}</option>)}
                        </select>
                    </div>
                    <div className="form-group">
                        <label className="form-label">{t('รหัสห้อง', 'Room Code')}</label>
                        <input type="text" className="form-control" placeholder={t('รหัสห้อง', 'Room code')} value={form.roomCode} onChange={e => setForm({ ...form, roomCode: e.target.value })} />
                    </div>
                </div>
                <div className="form-group">
                    <label className="form-label">{t('ชื่อห้อง', 'Room Name')}</label>
                    <input type="text" className="form-control" placeholder={t('ชื่อห้อง', 'Room name')} value={form.roomName} onChange={e => setForm({ ...form, roomName: e.target.value })} />
                </div>

                {/* Communication */}
                <div style={{ marginBottom: 8, marginTop: 8, fontFamily: MONO, fontWeight: 700, fontSize: '10.5px', color: C.accent, textTransform: 'uppercase', letterSpacing: '1px' }}>{t('การสื่อสาร', 'COMMUNICATION')}</div>
                <div className="form-row">
                    <div className="form-group">
                        <label className="form-label">{t('ลูป', 'Loop')}</label>
                        <select className="form-control" value={form.loopId} onChange={e => setForm({ ...form, loopId: e.target.value })}>
                            <option value="">— {t('เลือก', 'Select')} —</option>
                            {loops.map(l => <option key={l.loop_id} value={l.loop_id}>{l.port_no} ({l.baudrate})</option>)}
                        </select>
                    </div>
                    <div className="form-group">
                        <label className="form-label">{t('ที่อยู่ Modbus', 'Modbus Address')}</label>
                        <input type="text" className="form-control" placeholder={t('เช่น 1', 'e.g. 1')} maxLength={10} value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} />
                    </div>
                </div>
                <div className="form-row">
                    <div className="form-group">
                        <label className="form-label">{t('ที่อยู่ IP', 'IP Address')}</label>
                        <input type="text" className="form-control" placeholder={t('เช่น 192.168.1.100', 'e.g. 192.168.1.100')} value={form.ipAddress} onChange={e => setForm({ ...form, ipAddress: e.target.value })} />
                    </div>
                    <div className="form-group">
                        <label className="form-label">{t('หมายเลขพอร์ต', 'Port Number')}</label>
                        <input type="number" className="form-control" placeholder={t('เช่น 502', 'e.g. 502')} value={form.portNumber} onChange={e => setForm({ ...form, portNumber: e.target.value })} />
                    </div>
                </div>

                {/* Electrical */}
                <div style={{ marginBottom: 8, marginTop: 8, fontFamily: MONO, fontWeight: 700, fontSize: '10.5px', color: C.accent, textTransform: 'uppercase', letterSpacing: '1px' }}>{t('ระบบไฟฟ้า', 'ELECTRICAL')}</div>
                <div className="form-row">
                    <div className="form-group">
                        <label className="form-label">{t('เฟส', 'Phase')}</label>
                        <select className="form-control" value={form.phase} onChange={e => setForm({ ...form, phase: e.target.value })}>
                            <option value="">— {t('เลือก', 'Select')} —</option>
                            <option value="1">{t('1 เฟส', '1 Phase')}</option>
                            <option value="3">{t('3 เฟส', '3 Phase')}</option>
                        </select>
                    </div>
                    <div className="form-group">
                        <label className="form-label">{t('วงจร (Circuit)', 'Circuit')}</label>
                        <input type="text" className="form-control" placeholder={t('เช่น MDB-01', 'e.g. MDB-01')} maxLength={50} value={form.circuit} onChange={e => setForm({ ...form, circuit: e.target.value })} />
                    </div>
                </div>
                <div className="form-row">
                    <div className="form-group">
                        <label className="form-label">{t('ชั้น', 'Floor')}</label>
                        <input type="number" className="form-control" placeholder={t('เช่น 1', 'e.g. 1')} value={form.floor} onChange={e => setForm({ ...form, floor: e.target.value })} />
                    </div>
                    <div className="form-group">
                        <label className="form-label">{t('มิเตอร์หลัก', 'Parent Meter')}</label>
                        <select className="form-control" value={form.parentMeterId} onChange={e => setForm({ ...form, parentMeterId: e.target.value })}>
                            <option value="">— {t('ไม่มี', 'None')} —</option>
                            {data.filter(m => m.meter_id !== editId).map(m => <option key={m.meter_id} value={m.meter_id}>{m.meter_code} — {m.meter_name}</option>)}
                        </select>
                    </div>
                </div>

                {/* Status */}
                <div style={{ marginBottom: 8, marginTop: 8, fontFamily: MONO, fontWeight: 700, fontSize: '10.5px', color: C.accent, textTransform: 'uppercase', letterSpacing: '1px' }}>{t('สถานะ', 'STATUS')}</div>
                <div className="form-row">
                    <div className="form-group">
                        <label className="form-label">{t('สถานะ', 'Status')}</label>
                        <select className="form-control" value={form.status} onChange={e => setForm({ ...form, status: e.target.value })}>
                            <option value="Manual">Manual</option>
                            <option value="Auto">Auto</option>
                            <option value="Offline">Offline</option>
                        </select>
                    </div>
                    <div className="form-group">
                        <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 24 }}>
                            <input type="checkbox" checked={form.isActive} onChange={e => setForm({ ...form, isActive: e.target.checked })} style={{ width: 18, height: 18, accentColor: 'var(--success)' }} />
                            {t('ใช้งาน', 'Active')}
                        </label>
                    </div>
                </div>
            </Modal>

            {/* Delete */}
            <Modal isOpen={showDelete} onClose={() => setShowDelete(false)} title={t('ยืนยันการลบ', 'Confirm Delete')} size="sm"
                footer={<div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}><button className="btn btn-outline" onClick={() => setShowDelete(false)} disabled={deleting}>{t('ยกเลิก', 'Cancel')}</button><button className="btn btn-danger" onClick={handleDeleteConfirm} disabled={deleting}>{deleting ? t('กำลังลบ...', 'Deleting...') : t('ลบ', 'Delete')}</button></div>}
            >
                <div style={{ textAlign: 'center', padding: '12px 0' }}>
                    <div style={{ fontSize: 48, marginBottom: 12 }}>⚠️</div>
                    <p style={{ fontSize: 16, marginBottom: 8 }}>{t('ลบมิเตอร์', 'Delete meter')}</p>
                    <p style={{ fontSize: 18, fontWeight: 700, color: 'var(--danger)' }}>"{deleteTarget?.meter_code} — {deleteTarget?.meter_name}"</p>
                    <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 8 }}>{t('ข้อมูลประวัติทั้งหมดของมิเตอร์นี้จะยังคงอยู่ แต่อาจขาดการเชื่อมโยง', 'All historical data for this meter will remain but may become orphaned.')}</p>
                </div>
            </Modal>

            {/* ==========================================
                IMPORT PREVIEW MODAL
                ========================================== */}
            <Modal
                isOpen={showImportPreview}
                onClose={() => setShowImportPreview(false)}
                title={`📥 ${t('ตรวจสอบข้อมูลก่อนนำเข้า', 'Review Import Data')}`}
                size="lg"
                footer={
                    <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                        <button className="btn btn-outline" onClick={() => setShowImportPreview(false)} disabled={importing}>
                            {t('ยกเลิก', 'Cancel')}
                        </button>
                        <button
                            className="btn btn-primary"
                            onClick={handleConfirmImport}
                            disabled={importing}
                            style={{ background: '#10b981', border: 'none', display: 'flex', alignItems: 'center', gap: 6 }}
                        >
                            {importing ? (
                                <>{t('กำลังนำเข้า...', 'Importing...')}</>
                            ) : (
                                <>✅ {t('ยืนยันนำเข้า', 'Confirm Import')} ({parsedMeters.length} {t('รายการ', 'records')})</>
                            )}
                        </button>
                    </div>
                }
            >
                {/* File & Sheet Selection Header */}
                <div style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12,
                    marginBottom: 16, padding: '10px 14px', background: C.panel2,
                    borderRadius: 0, border: `1px solid ${C.line}`,
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span style={{ fontSize: 22 }}>📄</span>
                        <div>
                            <div style={{ fontFamily: MONO, fontWeight: 700, fontSize: '12px', color: C.ink }}>{importFileName}</div>
                            <div style={{ fontFamily: MONO, fontSize: '10.5px', color: C.sub }}>
                                {parsedMeters.length} {t('แถวข้อมูลที่พบ', 'DATA ROWS FOUND')}
                            </div>
                        </div>
                    </div>

                    {availableSheets.length > 1 && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <label style={{ fontFamily: MONO, fontSize: '11px', fontWeight: 700, color: C.ink }}>
                                📑 {t('เลือก Sheet', 'Select Sheet')}:
                            </label>
                            <select
                                className="form-control"
                                style={{ width: 'auto', minWidth: 160, padding: '4px 8px', fontSize: 12, fontFamily: MONO }}
                                value={selectedSheet}
                                onChange={(e) => handleSheetSelect(e.target.value)}
                            >
                                {availableSheets.map((sName) => (
                                    <option key={sName} value={sName}>
                                        {sName}
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}
                </div>

                {/* Summary Cards */}
                <div style={{
                    display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))',
                    gap: 8, marginBottom: 16,
                }}>
                    {[
                        { label: t('มิเตอร์', 'Meters'), value: importSummary.total, icon: '⚡', color: '#3b82f6' },
                        { label: t('ไซต์', 'Sites'), value: importSummary.sites.length, icon: '📍', color: '#10b981' },
                        { label: t('อาคาร', 'Buildings'), value: importSummary.buildings.length, icon: '🏢', color: '#8b5cf6' },
                        { label: t('โซน', 'Zones'), value: importSummary.zones.length, icon: '🧭', color: '#f59e0b' },
                        { label: t('ประเภท', 'Types'), value: importSummary.meterTypes.length, icon: '🔌', color: '#06b6d4' },
                        { label: t('รุ่น', 'Models'), value: importSummary.meterModels.length, icon: '🏭', color: '#ef4444' },
                        { label: t('ลูป', 'Loops'), value: importSummary.loops.length, icon: '🔄', color: '#6366f1' },
                    ].map((card, idx) => (
                        <div key={idx} style={{
                            padding: '10px 8px', borderRadius: 8,
                            background: `${card.color}15`,
                            border: `1px solid ${card.color}30`,
                            textAlign: 'center',
                        }}>
                            <div style={{ fontSize: 18 }}>{card.icon}</div>
                            <div style={{ fontSize: 20, fontWeight: 800, color: card.color }}>{card.value}</div>
                            <div style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>{card.label}</div>
                        </div>
                    ))}
                </div>

                {/* Master Data that will be auto-created */}
                <div style={{
                    padding: '10px 14px', marginBottom: 16,
                    background: '#f59e0b15', border: '1px solid #f59e0b30', borderRadius: 6,
                }}>
                    <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6, color: '#f59e0b' }}>
                        ⚡ {t('Master Data ที่จะถูกสร้างอัตโนมัติ (ถ้ายังไม่มีในระบบ)', 'Master Data will be auto-created if not existing')}
                    </div>
                    <div style={{ fontSize: 12, lineHeight: 1.8 }}>
                        <div>📍 <strong>{t('ไซต์', 'Sites')}:</strong> {importSummary.sites.join(', ') || '—'}</div>
                        <div>🏢 <strong>{t('อาคาร', 'Buildings')}:</strong> {importSummary.buildings.join(', ') || '—'}</div>
                        <div>🧭 <strong>{t('โซน', 'Zones')}:</strong> {importSummary.zones.join(', ') || '—'}</div>
                        <div>🔌 <strong>{t('ประเภท', 'Types')}:</strong> {importSummary.meterTypes.join(', ') || '—'}</div>
                        <div>🏭 <strong>{t('รุ่น/แบรนด์', 'Models/Brands')}:</strong> {importSummary.meterModels.join(', ') || '—'}</div>
                    </div>
                </div>

                {/* Data Preview Table */}
                <div style={{ fontFamily: MONO, fontWeight: 700, fontSize: '10.5px', marginBottom: 8, color: C.accent, letterSpacing: '1px', textTransform: 'uppercase' }}>
                    📋 {t('ตัวอย่างข้อมูล', 'DATA PREVIEW')} ({t('แสดง 10 แถวแรก', 'FIRST 10 ROWS')})
                </div>
                <div style={{ overflowX: 'auto', maxHeight: 320, borderRadius: 0, border: `1px solid ${C.line}` }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11, minWidth: 1000 }}>
                        <thead>
                            <tr style={{ background: C.bar, position: 'sticky', top: 0, color: C.ink, zIndex: 1 }}>
                                {previewColumns.map((col, idx) => (
                                    <th key={idx} style={{
                                        padding: '7px 8px', fontFamily: MONO, fontWeight: 700, fontSize: '10px',
                                        letterSpacing: 0.5, textAlign: 'left', whiteSpace: 'nowrap',
                                        borderBottom: `2px solid ${C.accent}`,
                                        width: col.width,
                                    }}>{col.label}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {parsedMeters.slice(0, 10).map((m, idx) => (
                                <tr key={idx} style={{ borderBottom: `1px solid ${C.line}`, background: idx % 2 === 0 ? 'transparent' : C.panel2, fontFamily: MONO }}>
                                    <td style={{ padding: '6px 8px', color: 'var(--text-muted)' }}>{m.no || idx + 1}</td>
                                    <td style={{ padding: '6px 8px', fontWeight: 600, fontFamily: 'monospace' }}>{m.meterCode || '—'}</td>
                                    <td style={{ padding: '6px 8px' }}>{m.meterName || '—'}</td>
                                    <td style={{ padding: '6px 8px' }}>{m.siteName || '—'}</td>
                                    <td style={{ padding: '6px 8px', color: '#10b981' }}>{m.siteEl || '—'}</td>
                                    <td style={{ padding: '6px 8px' }}>{m.building || '—'}</td>
                                    <td style={{ padding: '6px 8px', textAlign: 'center' }}>{m.floor ?? '—'}</td>
                                    <td style={{ padding: '6px 8px' }}>
                                        {m.zone ? (
                                            <span style={{
                                                background: '#8b5cf620', color: '#a78bfa',
                                                padding: '2px 6px', borderRadius: 4, fontSize: 10,
                                            }}>{m.zone}</span>
                                        ) : '—'}
                                    </td>
                                    <td style={{ padding: '6px 8px', fontSize: 10.5 }}>{m.roomName || m.roomCode || '—'}</td>
                                    <td style={{ padding: '6px 8px' }}>{m.meterGroup || '—'}</td>
                                    <td style={{ padding: '6px 8px' }}>{m.meterType || '—'}</td>
                                    <td style={{ padding: '6px 8px' }}>{m.meterModel || '—'}</td>
                                    <td style={{ padding: '6px 8px', textAlign: 'center', fontWeight: 600 }}>{m.address || '—'}</td>
                                    <td style={{ padding: '6px 8px', textAlign: 'center' }}>{m.phase || '—'}</td>
                                    <td style={{ padding: '6px 8px', textAlign: 'center' }}>{m.loop || '—'}</td>
                                    <td style={{ padding: '6px 8px', fontSize: 10.5 }}>{m.converter || m.ipAddress || '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                {parsedMeters.length > 10 && (
                    <div style={{ textAlign: 'center', fontSize: 12, color: 'var(--text-muted)', padding: '8px 0' }}>
                        ... {t('และอีก', 'and')} {parsedMeters.length - 10} {t('แถว', 'more rows')}
                    </div>
                )}
            </Modal>

            {/* ==========================================
                IMPORT RESULT MODAL
                ========================================== */}
            <Modal
                isOpen={showImportResult}
                onClose={() => { setShowImportResult(false); setImportResult(null); }}
                title={`${importResult?.imported > 0 ? '✅' : '⚠️'} ${t('ผลการนำเข้า', 'Import Results')}`}
                size="md"
                footer={
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button className="btn btn-primary" onClick={() => { setShowImportResult(false); setImportResult(null); }}>
                            {t('ปิด', 'Close')}
                        </button>
                    </div>
                }
            >
                {importResult && (
                    <div style={{ padding: '8px 0' }}>
                        {/* Result Summary */}
                        <div style={{
                            display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12, marginBottom: 16,
                        }}>
                            <div style={{ textAlign: 'center', padding: 16, borderRadius: 8, background: '#10b98115', border: '1px solid #10b98130' }}>
                                <div style={{ fontSize: 28, fontWeight: 800, color: '#10b981' }}>{importResult.imported}</div>
                                <div style={{ fontSize: 12, fontWeight: 600, color: '#10b981' }}>{t('นำเข้าใหม่', 'Inserted')}</div>
                            </div>
                            <div style={{ textAlign: 'center', padding: 16, borderRadius: 8, background: '#3b82f615', border: '1px solid #3b82f630' }}>
                                <div style={{ fontSize: 28, fontWeight: 800, color: '#3b82f6' }}>{importResult.updated || 0}</div>
                                <div style={{ fontSize: 12, fontWeight: 600, color: '#3b82f6' }}>{t('อัปเดต', 'Updated')}</div>
                            </div>
                            <div style={{ textAlign: 'center', padding: 16, borderRadius: 8, background: '#f59e0b15', border: '1px solid #f59e0b30' }}>
                                <div style={{ fontSize: 28, fontWeight: 800, color: '#f59e0b' }}>{importResult.skipped}</div>
                                <div style={{ fontSize: 12, fontWeight: 600, color: '#f59e0b' }}>{t('ข้าม', 'Skipped')}</div>
                            </div>
                            <div style={{ textAlign: 'center', padding: 16, borderRadius: 8, background: '#ef444415', border: '1px solid #ef444430' }}>
                                <div style={{ fontSize: 28, fontWeight: 800, color: '#ef4444' }}>{importResult.errors?.length || 0}</div>
                                <div style={{ fontSize: 12, fontWeight: 600, color: '#ef4444' }}>{t('ข้อผิดพลาด', 'Errors')}</div>
                            </div>
                        </div>

                        {/* Created Master Data */}
                        {importResult.createdMasterData && (
                            <div style={{
                                padding: '10px 14px', marginBottom: 12,
                                background: '#8b5cf615', border: '1px solid #8b5cf630', borderRadius: 6,
                            }}>
                                <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6, color: '#8b5cf6' }}>
                                    🆕 {t('Master Data ที่สร้างใหม่', 'Newly Created Master Data')}
                                </div>
                                <div style={{ fontSize: 12, lineHeight: 1.8 }}>
                                    {importResult.createdMasterData.sites?.length > 0 && (
                                        <div>📍 <strong>{t('ไซต์', 'Sites')}:</strong> {importResult.createdMasterData.sites.join(', ')}</div>
                                    )}
                                    {importResult.createdMasterData.buildings?.length > 0 && (
                                        <div>🏢 <strong>{t('อาคาร', 'Buildings')}:</strong> {importResult.createdMasterData.buildings.join(', ')}</div>
                                    )}
                                    {importResult.createdMasterData.zones?.length > 0 && (
                                        <div>📍 <strong>{t('โซน', 'Zones')}:</strong> {importResult.createdMasterData.zones.join(', ')}</div>
                                    )}
                                    {importResult.createdMasterData.meterTypes?.length > 0 && (
                                        <div>🔌 <strong>{t('ประเภท', 'Types')}:</strong> {importResult.createdMasterData.meterTypes.join(', ')}</div>
                                    )}
                                    {importResult.createdMasterData.meterBrands?.length > 0 && (
                                        <div>🏭 <strong>{t('รุ่น', 'Models')}:</strong> {importResult.createdMasterData.meterBrands.join(', ')}</div>
                                    )}
                                    {importResult.createdMasterData.loops?.length > 0 && (
                                        <div>🔄 <strong>{t('ลูป', 'Loops')}:</strong> Loop {importResult.createdMasterData.loops.join(', ')}</div>
                                    )}
                                    {Object.values(importResult.createdMasterData).every((v: any) => !v?.length) && (
                                        <div style={{ color: 'var(--text-muted)' }}>{t('ไม่มี — ข้อมูล Master ทั้งหมดมีอยู่แล้ว', 'None — all master data already existed')}</div>
                                    )}
                                </div>
                            </div>
                        )}

                        {/* Error details */}
                        {importResult.errors?.length > 0 && (
                            <div style={{
                                padding: '10px 14px',
                                background: '#ef444415', border: '1px solid #ef444430', borderRadius: 6,
                                maxHeight: 200, overflowY: 'auto',
                            }}>
                                <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6, color: '#ef4444' }}>
                                    ⚠️ {t('รายละเอียดข้อผิดพลาด', 'Error Details')}
                                </div>
                                {importResult.errors.map((err: any, idx: number) => (
                                    <div key={idx} style={{ fontSize: 12, padding: '3px 0', borderBottom: '1px solid #ef444420' }}>
                                        <strong>{t('แถว', 'Row')} {err.row}:</strong> {err.message}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </Modal>

            {/* Manual Entry Modal */}
            <Modal
                isOpen={showManualModal}
                onClose={() => { setShowManualModal(false); setSelectedMeterForManual(null); setManualMeterSelectId(''); }}
                title={t('Add Manual', 'Add Manual')}
                size="md"
                footer={
                    <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                        <button className="btn btn-outline" onClick={() => { setShowManualModal(false); setSelectedMeterForManual(null); setManualMeterSelectId(''); }} disabled={manualSaving}>
                            {t('ยกเลิก', 'Cancel')}
                        </button>
                        <button className="btn btn-primary" onClick={handleSaveManual} disabled={manualSaving} style={{ background: C.accent }}>
                            {manualSaving ? t('กำลังบันทึก...', 'Saving...') : t('Save', 'Save')}
                        </button>
                    </div>
                }
            >
                {manualError && <div className="form-error-banner" style={{ marginBottom: 12 }}>{manualError}</div>}

                {!selectedMeterForManual && (
                    <div className="form-group" style={{ marginBottom: 16 }}>
                        <label className="form-label" style={{ fontWeight: 600 }}>{t('เลือกมิเตอร์', 'Select Meter')} <span style={{ color: 'var(--danger)' }}>*</span></label>
                        <select
                            className="form-control"
                            value={manualMeterSelectId}
                            onChange={(e) => {
                                const mId = e.target.value;
                                setManualMeterSelectId(mId);
                                const found = allMetersForSelect.find(m => m.meter_id.toString() === mId);
                                if (found) {
                                    setSelectedMeterForManual(found);
                                }
                            }}
                        >
                            <option value="">— {t('เลือกมิเตอร์', 'Select Meter')} —</option>
                            {allMetersForSelect.map(m => (
                                <option key={m.meter_id} value={m.meter_id}>
                                    {m.meter_code} — {m.meter_name}
                                </option>
                            ))}
                        </select>
                    </div>
                )}

                <div className="form-row">
                    <div className="form-group">
                        <label className="form-label" style={{ fontWeight: 600 }}>{t('รหัสมิเตอร์', 'Meter Code')}</label>
                        <input type="text" className="form-control" value={selectedMeterForManual?.meter_code || ''} disabled style={{ backgroundColor: C.panel2, opacity: 0.8 }} />
                    </div>
                    <div className="form-group">
                        <label className="form-label" style={{ fontWeight: 600 }}>{t('ชื่อมิเตอร์', 'Meter Name')}</label>
                        <input type="text" className="form-control" value={selectedMeterForManual?.meter_name || ''} disabled style={{ backgroundColor: C.panel2, opacity: 0.8 }} />
                    </div>
                </div>

                <div className="form-row">
                    <div className="form-group">
                        <label className="form-label" style={{ fontWeight: 600 }}>{t('อาคาร', 'Building')}</label>
                        <input
                            type="text"
                            className="form-control"
                            value={
                                selectedMeterForManual
                                    ? (language === 'en'
                                        ? (selectedMeterForManual.building_name_en || selectedMeterForManual.building_name || '')
                                        : (selectedMeterForManual.building_name_th || selectedMeterForManual.building_name || ''))
                                    : ''
                            }
                            disabled
                            style={{ backgroundColor: C.panel2, opacity: 0.8 }}
                        />
                    </div>
                    <div className="form-group">
                        <label className="form-label" style={{ fontWeight: 600 }}>{t('โซน', 'Zone')}</label>
                        <input type="text" className="form-control" value={selectedMeterForManual?.zone_name || ''} disabled style={{ backgroundColor: C.panel2, opacity: 0.8 }} />
                    </div>
                </div>

                {/* Historical Readings (Previous 3 Months) */}
                {selectedMeterForManual && (
                    <div style={{ marginBottom: 16 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                            <label className="form-label" style={{ fontWeight: 600, margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                                <History size={14} color={C.accent} />
                                <span>{t('ประวัติการบันทึก 3 เดือนก่อนหน้า', 'Previous 3 Months History')}</span>
                            </label>
                            {loadingRecent && <span style={{ fontSize: 11, color: C.sub }}>{t('กำลังโหลด...', 'Loading...')}</span>}
                        </div>
                        {recentReadings.length === 0 ? (
                            <div style={{ padding: '10px 14px', background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 6, fontSize: 12, color: C.sub, textAlign: 'center' }}>
                                {loadingRecent ? t('กำลังโหลดข้อมูลประวัติ...', 'Loading history...') : t('ยังไม่มีประวัติการบันทึกก่อนหน้า', 'No previous history recorded')}
                            </div>
                        ) : (
                            <div style={{ border: `1px solid ${C.line}`, borderRadius: 6, overflow: 'hidden' }}>
                                <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse', fontFamily: MONO }}>
                                    <thead>
                                        <tr style={{ background: C.panel2, borderBottom: `1px solid ${C.line}`, color: C.sub }}>
                                            <th style={{ padding: '6px 10px', textAlign: 'left' }}>{t('วันที่บันทึก', 'Date')}</th>
                                            <th style={{ padding: '6px 10px', textAlign: 'right' }}>{t('เลขมิเตอร์ที่จด', 'Reading')}</th>
                                            <th style={{ padding: '6px 10px', textAlign: 'right' }}>{t('หน่วยที่ใช้', 'Usage')}</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {recentReadings.slice(0, 3).map((r, idx) => (
                                            <tr key={r.id || idx} style={{ borderBottom: idx < Math.min(recentReadings.length, 3) - 1 ? `1px solid ${C.line}` : 'none' }}>
                                                <td style={{ padding: '6px 10px', color: C.ink }}>
                                                    {r.date_keep ? new Date(r.date_keep).toLocaleDateString(language === 'th' ? 'th-TH' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : '—'}
                                                </td>
                                                <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 600, color: C.ink }}>
                                                    {Number(r.value || 0).toLocaleString(language === 'th' ? 'th-TH' : 'en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 })}
                                                </td>
                                                <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 600, color: r.diff != null && r.diff < 0 ? 'var(--danger, #ef4444)' : 'var(--success, #10b981)' }}>
                                                    {r.diff != null ? `${r.diff > 0 ? '+' : ''}${Number(r.diff).toLocaleString(language === 'th' ? 'th-TH' : 'en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 })}` : '—'}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                )}

                <div className="form-group" style={{ marginBottom: 16 }}>
                    <label className="form-label" style={{ fontWeight: 600 }}>{t('วันที่ทำรายการ', 'Transaction Date')} <span style={{ color: 'var(--danger)' }}>*</span></label>
                    <input type="date" className="form-control" value={manualDateKeep} onChange={e => setManualDateKeep(e.target.value)} />
                </div>

                <div className="form-group" style={{ marginBottom: 8 }}>
                    <label className="form-label" style={{ fontWeight: 600 }}>
                        {selectedMeterForManual?.meter_type_id === 2
                            ? t('ค่าน้ำ (ลบ.ม.)', 'Water Reading (m³)')
                            : selectedMeterForManual?.meter_type_id === 3
                            ? t('ค่าแก๊ส (ลบ.ม.)', 'Gas Reading (m³)')
                            : t('ค่าพลังงาน (kWh)', 'Energy Value (kWh)')} <span style={{ color: 'var(--danger)' }}>*</span>
                    </label>
                    <input
                        type="number"
                        step="0.001"
                        className="form-control"
                        placeholder="0.000"
                        value={manualValue}
                        onChange={e => setManualValue(e.target.value)}
                        autoFocus
                    />
                    {/* Guidance note */}
                    <div style={{ fontSize: 11, color: '#b45309', background: '#fef3c7', border: '1px solid #fde68a', borderRadius: 4, padding: '6px 10px', marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                        <span>{t('ให้คีย์ทศนิยม 3 ตำแหน่งที่เห็นจากหน้ามิเตอร์เท่านั้น ห้ามปัดเศษขึ้นหรือลง (เพราะมีผลกับการคำนวณมิเตอร์ครบรอบ MAX)', 'Enter up to 3 decimals exactly as shown on the meter. Do NOT round up or down.')}</span>
                    </div>

                    {/* Live Diff Preview */}
                    {(() => {
                        const prevVal = recentReadings[0]?.value != null ? Number(recentReadings[0].value) : null;
                        const num = parseFloat(manualValue);
                        if (prevVal === null || isNaN(num) || manualValue.trim() === '') return null;
                        const diff = num - prevVal;
                        
                        if (diff > 0) {
                            return (
                                <div style={{ fontSize: 12, color: '#15803d', background: '#dcfce7', border: '1px solid #bbf7d0', borderRadius: 4, padding: '6px 10px', marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                                    <CheckCircle2 size={14} style={{ flexShrink: 0 }} />
                                    <span>{t('ผลต่างรอบนี้', 'Current Usage')}: <strong>+{diff.toFixed(3)}</strong> (เลขก่อนหน้า: {prevVal.toFixed(3)})</span>
                                </div>
                            );
                        } else if (diff === 0) {
                            return (
                                <div style={{ fontSize: 12, color: C.sub, background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 4, padding: '6px 10px', marginTop: 6 }}>
                                    <span>{t('ผลต่างรอบนี้: 0.000 (ไม่มีการใช้พลังงาน/น้ำ ค่าเท่ากับครั้งก่อน)', 'Usage: 0.000 (No usage, equal to previous reading)')}</span>
                                </div>
                            );
                        } else if (diff >= -0.005) {
                            return (
                                <div style={{ fontSize: 12, color: '#b91c1c', background: '#fee2e2', border: '1px solid #fecaca', borderRadius: 4, padding: '6px 10px', marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                                    <AlertCircle size={14} style={{ flexShrink: 0 }} />
                                    <span><strong>{t('คำเตือน', 'Warning')}:</strong> {t(`ค่าน้อยกว่าครั้งก่อนเล็กน้อย (${diff.toFixed(3)}) อาจเกิดจากการปัดเศษ หากไม่มีการใช้ ให้คีย์เท่ากับค่าเดิม (${prevVal.toFixed(3)})`, `Slightly less than previous (${diff.toFixed(3)}). If no usage, enter equal to previous (${prevVal.toFixed(3)}).`)}</span>
                                </div>
                            );
                        } else {
                            return (
                                <div style={{ fontSize: 12, color: '#c2410c', background: '#ffedd5', border: '1px solid #fed7aa', borderRadius: 4, padding: '6px 10px', marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                                    <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                                    <span><strong>{t('ตรวจพบเลขน้อยกว่าครั้งก่อน', 'Lower Reading Detected')}:</strong> {t(`ผลต่าง ${diff.toFixed(3)} (หากมิเตอร์ครบรอบ Rollover ระบบจะคำนวณตามสูตร MAX)`, `Diff: ${diff.toFixed(3)}. If rollover, MAX formula will be applied.`)}</span>
                                </div>
                            );
                        }
                    })()}
                </div>
            </Modal>

            {/* QR Code Modal */}
            <Modal
                isOpen={showQrModal}
                onClose={() => setShowQrModal(false)}
                title={t('QR Code สำหรับลงบันทึกข้อมูล', 'QR Code for Manual Entry')}
                size="sm"
                footer={
                    <div style={{ display: 'flex', gap: 10, justifyContent: 'center', width: '100%' }}>
                        <button className="btn btn-outline" onClick={() => setShowQrModal(false)}>
                            {t('ปิด', 'Close')}
                        </button>
                        <button
                            className="btn btn-primary"
                            onClick={() => {
                                if (!selectedMeterForQr) return;
                                const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(`${window.location.origin}/master/meters?manual_id=${selectedMeterForQr.meter_id}`)}`;
                                fetch(qrUrl)
                                    .then(response => response.blob())
                                    .then(blob => {
                                        const url = window.URL.createObjectURL(blob);
                                        const a = document.createElement('a');
                                        a.href = url;
                                        a.download = `QR_Meter_${selectedMeterForQr.meter_code || selectedMeterForQr.meter_id}.png`;
                                        document.body.appendChild(a);
                                        a.click();
                                        document.body.removeChild(a);
                                        window.URL.revokeObjectURL(url);
                                    })
                                    .catch(err => console.error('Error downloading QR code:', err));
                            }}
                            style={{ background: 'var(--success, #10b981)', borderColor: 'var(--success, #10b981)' }}
                        >
                            📥 {t('ดาวน์โหลด QR', 'Download QR')}
                        </button>
                    </div>
                }
            >
                {selectedMeterForQr && (
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', padding: '10px 0' }}>
                        <div style={{
                            padding: 16,
                            background: '#fff',
                            borderRadius: 8,
                            boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
                            marginBottom: 16,
                            display: 'inline-block'
                        }}>
                            <img
                                src={`https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(`${window.location.origin}/master/meters?manual_id=${selectedMeterForQr.meter_id}`)}`}
                                alt={`QR Code for Meter ${selectedMeterForQr.meter_code}`}
                                style={{ width: 200, height: 200, display: 'block' }}
                            />
                        </div>
                        <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>
                            {selectedMeterForQr.meter_code}
                        </div>
                        <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 8 }}>
                            {selectedMeterForQr.meter_name}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                            {(language === 'en' ? (selectedMeterForQr.building_name_en || selectedMeterForQr.building_name) : (selectedMeterForQr.building_name_th || selectedMeterForQr.building_name)) ? `🏢 ${language === 'en' ? (selectedMeterForQr.building_name_en || selectedMeterForQr.building_name) : (selectedMeterForQr.building_name_th || selectedMeterForQr.building_name)}` : ''} 
                            {selectedMeterForQr.zone_name ? ` 📍 ${selectedMeterForQr.zone_name}` : ''}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 12, wordBreak: 'break-all', fontFamily: 'monospace', maxWidth: '100%', opacity: 0.7 }}>
                            {`${window.location.origin}/master/meters?manual_id=${selectedMeterForQr.meter_id}`}
                        </div>
                    </div>
                )}
            </Modal>
        </div>
    );
};

export default MetersPage;
