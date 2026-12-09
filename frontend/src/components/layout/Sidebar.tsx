import React, { useState, useMemo, useEffect } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useTheme } from '../../contexts/ThemeContext';
import { useAuth } from '../../contexts/AuthContext';
import { useLanguage } from '../../contexts/LanguageContext';
import { redisDiscoveryApi } from '../../api/client';
import {
    Settings, Building2, Users, User, MapPin, Construction,
    Package, Plug, Tag, RefreshCw, Zap, Layers,
    Wrench, Bell, AlertTriangle, Coins, TrendingDown, Map, Upload, Trash2, ShieldCheck,
    Radio, BarChart3, Network, Activity,
    FileText, BarChartBig, History, GitCompare, Clock,
    LayoutDashboard, MapPinned, Gauge, Table, CalendarDays, CalendarRange, AudioWaveform,
    type LucideIcon,
} from 'lucide-react';
import logo from '../../assets/logo.jpg';

interface NavItem {
    labelEn: string;
    labelTh: string;
    path: string;
    icon: LucideIcon;
    permissionKey: string;
    /** Only shown to role=admin. */
    adminOnly?: boolean;
    /** Live counter shown next to the label. */
    badge?: 'redisNewChannels';
}

interface NavGroup {
    titleEn: string;
    titleTh: string;
    icon: LucideIcon;
    items: NavItem[];
}

const navGroups: NavGroup[] = [
    {
        titleEn: 'Dashboards',
        titleTh: 'แดชบอร์ด',
        icon: LayoutDashboard,
        items: [
            { labelEn: 'Realtime Dashboard', labelTh: 'แดชบอร์ดเรียลไทม์', path: '/dashboard/zone', icon: MapPinned, permissionKey: 'dashboard' },
            { labelEn: 'MDB Dashboard', labelTh: 'แดชบอร์ด MDB', path: '/dashboard/mdb', icon: Gauge, permissionKey: 'dashboard' },
            { labelEn: 'Demand Dashboard', labelTh: 'แดชบอร์ดดีมานด์พีค', path: '/dashboard/demand', icon: TrendingDown, permissionKey: 'dashboard' },
            { labelEn: 'Harmonic Dashboard', labelTh: 'แดชบอร์ดฮาร์มอนิก', path: '/dashboard/harmonics', icon: AudioWaveform, permissionKey: 'dashboard' },
        ],
    },
    {
        titleEn: 'Monitoring',
        titleTh: 'การตรวจสอบระบบ',
        icon: Radio,
        items: [
            { labelEn: 'Sensors Dashboard', labelTh: 'แดชบอร์ดเซ็นเซอร์', path: '/monitoring/realtime', icon: Activity, permissionKey: 'monitoring' },
            { labelEn: 'Layout Diagram', labelTh: 'แผนผังระบบไฟฟ้า', path: '/monitoring/layout', icon: Network, permissionKey: 'monitoring' },
            // { labelEn: 'Demand Peak Forecast', labelTh: 'คาดการณ์ดีมานด์สูงสุด', path: '/monitoring/demand-peak', icon: Zap, permissionKey: 'monitoring' },
        ],
    },
    {
        titleEn: 'Reports',
        titleTh: 'รายงาน',
        icon: FileText,
        items: [
            { labelEn: 'Consumption Report', labelTh: 'รายงานการใช้พลังงาน', path: '/reports/consumption', icon: Table, permissionKey: 'reports' },
            { labelEn: 'Energy Report', labelTh: 'รายงานการใช้พลังงานทั่วไป', path: '/reports/energy', icon: BarChartBig, permissionKey: 'reports' },
            { labelEn: 'Energy Monthly Report', labelTh: 'รายงานค่าไฟรายเดือน', path: '/reports/energy-monthly', icon: CalendarDays, permissionKey: 'reports' },
            { labelEn: 'TOU Report', labelTh: 'รายงาน TOU', path: '/reports/tou', icon: Clock, permissionKey: 'reports' },
            { labelEn: 'TOU Monthly Report', labelTh: 'รายงาน TOU รายเดือน', path: '/reports/tou-monthly', icon: CalendarRange, permissionKey: 'reports' },
            { labelEn: 'Monthly Comparison', labelTh: 'รายงานเปรียบเทียบรายเดือน', path: '/reports/comparison', icon: GitCompare, permissionKey: 'reports' },
            { labelEn: 'Historical Report', labelTh: 'รายงานข้อมูลย้อนหลัง', path: '/reports/history', icon: History, permissionKey: 'reports' },
            { labelEn: 'Alarm Reports', labelTh: 'รายงานการแจ้งเตือน', path: '/reports/alarms', icon: Clock, permissionKey: 'reports' },
        ],
    },
    {
        titleEn: 'Settings',
        titleTh: 'การตั้งค่า',
        icon: Wrench,
        items: [
            { labelEn: 'Alarm Groups', labelTh: 'กลุ่มแจ้งเตือน', path: '/settings/alarm-groups', icon: Bell, permissionKey: 'alarms' },
            { labelEn: 'Alarm Settings', labelTh: 'ตั้งค่าแจ้งเตือน', path: '/settings/alarm-configs', icon: AlertTriangle, permissionKey: 'alarms' },
            { labelEn: 'Billing Tariffs', labelTh: 'อัตราค่าไฟฟ้า', path: '/settings/billing', icon: Coins, permissionKey: 'billing' },
            { labelEn: 'Demand & Savings', labelTh: 'ดีมานด์ & ประหยัด', path: '/settings/demand', icon: TrendingDown, permissionKey: 'settings' },
            { labelEn: 'Layout Settings', labelTh: 'ตั้งค่าแผนผัง', path: '/settings/layouts', icon: Map, permissionKey: 'settings' },
            { labelEn: 'Export Settings', labelTh: 'ตั้งค่าการ Export', path: '/settings/export', icon: Upload, permissionKey: 'settings' },
            { labelEn: 'Data Cleanup', labelTh: 'ล้างข้อมูล Realtime', path: '/settings/data-cleanup', icon: Trash2, permissionKey: 'settings' },
            { labelEn: 'License & Quota', labelTh: 'License & โควตามิเตอร์', path: '/settings/license', icon: ShieldCheck, permissionKey: 'settings' },
            { labelEn: 'Redis Channels', labelTh: 'Redis Channels / ผูกมิเตอร์', path: '/settings/redis-channels', icon: Radio, permissionKey: 'settings', adminOnly: true, badge: 'redisNewChannels' },
        ],
    },
    {
        titleEn: 'Master Data',
        titleTh: 'ข้อมูลหลัก',
        icon: Package,
        items: [
            { labelEn: 'Meter Types', labelTh: 'ประเภทมิเตอร์', path: '/master/types', icon: Plug, permissionKey: 'meters' },
            { labelEn: 'Sub Types', labelTh: 'ประเภทย่อย', path: '/master/subtypes', icon: Layers, permissionKey: 'meters' },
            { labelEn: 'Models', labelTh: 'รุ่นมิเตอร์', path: '/master/brands', icon: Tag, permissionKey: 'meters' },
            { labelEn: 'Loops', labelTh: 'วงจรการจ่ายไฟ', path: '/master/loops', icon: RefreshCw, permissionKey: 'meters' },
            { labelEn: 'Meters', labelTh: 'มิเตอร์', path: '/master/meters', icon: Zap, permissionKey: 'meters' },
        ],
    },
    {
        titleEn: 'Administration',
        titleTh: 'การจัดการระบบ',
        icon: Settings,
        items: [
            { labelEn: 'Company Info', labelTh: 'ข้อมูลบริษัท', path: '/admin/company', icon: Building2, permissionKey: 'company' },
            { labelEn: 'User Groups', labelTh: 'กลุ่มผู้ใช้งาน', path: '/admin/groups', icon: Users, permissionKey: 'users' },
            { labelEn: 'Users', labelTh: 'ผู้ใช้งาน', path: '/admin/users', icon: User, permissionKey: 'users' },
            { labelEn: 'Sites', labelTh: 'สถานที่ / สาขา', path: '/admin/sites', icon: MapPin, permissionKey: 'sites' },
            { labelEn: 'Buildings', labelTh: 'อาคาร', path: '/admin/buildings', icon: Construction, permissionKey: 'sites' },
        ],
    },
];

interface SidebarProps {
    collapsed: boolean;
    mobileOpen: boolean;
    onToggle: () => void;
    onNavigate: () => void;
}

const Sidebar: React.FC<SidebarProps> = ({ collapsed, mobileOpen, onToggle, onNavigate }) => {
    const location = useLocation();
    const { theme } = useTheme();
    const { user, selectedSiteId } = useAuth();
    const { t } = useLanguage();
    const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
    const isAdmin = user?.role === 'admin';
    const [badges, setBadges] = useState<Record<string, number>>({});

    // Newly discovered, not yet linked Redis channels (admin only)
    useEffect(() => {
        if (!isAdmin) return;
        let cancelled = false;
        const load = () => redisDiscoveryApi.summary()
            .then((res) => {
                const s = res?.data?.data ?? res?.data;
                if (!cancelled) setBadges((b) => ({ ...b, redisNewChannels: Number(s?.newToday) || 0 }));
            })
            .catch(() => { /* badge is optional */ });
        load();
        const id = setInterval(load, 60_000);
        return () => { cancelled = true; clearInterval(id); };
    }, [isAdmin]);

    // Filter nav groups and items based on user permissions
    const filteredNavGroups = useMemo(() => {
        const perms = user?.permissions || [];
        return navGroups
            .map(group => ({
                ...group,
                items: group.items.filter(item => {
                    return perms.includes(item.permissionKey) && (!item.adminOnly || isAdmin);
                }),
            }))
            .filter(group => group.items.length > 0);
    }, [user?.permissions, isAdmin]);

    const toggleGroup = (titleEn: string) => {
        setOpenGroups(prev => {
            const next = new Set(prev);
            if (next.has(titleEn)) next.delete(titleEn);
            else next.add(titleEn);
            return next;
        });
    };

    return (
        <aside className={`sidebar ${collapsed ? 'sidebar--collapsed' : ''} ${mobileOpen ? 'sidebar--mobile-open' : ''}`}>
            {/* Logo */}
            <div className="sidebar-brand">
                <div className="sidebar-brand__icon">
                    <img src={logo} alt="M Soft" className="sidebar-brand__logo" />
                </div>
                {!collapsed && (
                    <div className="sidebar-brand__text">
                        <span className="sidebar-brand__name">M <span>Soft</span></span>
                        <span className="sidebar-brand__sub">Energy Monitoring</span>
                    </div>
                )}
                <button className="sidebar-hamburger" onClick={onToggle} title={collapsed ? t('เปิดเมนู', 'Open menu') : t('ยุบเมนู', 'Collapse menu')}>
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                        <line x1="4" y1="6" x2="20" y2="6" />
                        <line x1="4" y1="12" x2="20" y2="12" />
                        <line x1="4" y1="18" x2="20" y2="18" />
                    </svg>
                </button>
            </div>

            {/* Nav */}
            <nav className="sidebar-nav">
                {filteredNavGroups.map(group => {
                    const groupTitle = t(group.titleTh, group.titleEn);
                    return (
                        <div key={group.titleEn} className="sidebar-section">
                            <button
                                className="sidebar-section__title"
                                onClick={() => toggleGroup(group.titleEn)}
                            >
                                {!collapsed && <span>{groupTitle}</span>}
                                {!collapsed && (
                                    <svg
                                        width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                                        style={{ transition: 'transform 0.25s', transform: openGroups.has(group.titleEn) ? 'rotate(180deg)' : 'rotate(0)' }}
                                    >
                                        <polyline points="6 9 12 15 18 9" />
                                    </svg>
                                )}
                            </button>
                            <div className={`sidebar-section__items ${openGroups.has(group.titleEn) ? 'sidebar-section__items--open' : ''}`}>
                                {group.items.map(item => {
                                    const IconComp = item.icon;
                                    const itemLabel = t(item.labelTh, item.labelEn);
                                    return (
                                        <NavLink
                                            key={item.path}
                                            to={item.path}
                                            className={({ isActive }) =>
                                                `sidebar-link ${isActive ? 'sidebar-link--active' : ''}`
                                            }
                                            title={itemLabel}
                                            onClick={onNavigate}
                                        >
                                            <span className="sidebar-link__icon">
                                                <IconComp size={18} strokeWidth={1.8} />
                                            </span>
                                            {!collapsed && <span className="sidebar-link__label">{itemLabel}</span>}
                                            {item.badge && (badges[item.badge] ?? 0) > 0 && (
                                                <span
                                                    title={t('channel ใหม่ที่ยังไม่ผูกมิเตอร์', 'new unlinked channels')}
                                                    style={{
                                                        marginLeft: 'auto', minWidth: 18, height: 18, padding: '0 5px', borderRadius: 9,
                                                        background: '#7c3aed', color: '#fff', fontSize: 10, fontWeight: 700,
                                                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                                    }}
                                                >
                                                    {badges[item.badge] > 99 ? '99+' : badges[item.badge]}
                                                </span>
                                            )}
                                        </NavLink>
                                    );
                                })}
                            </div>
                        </div>
                    );
                })}
            </nav>

            {/* Footer */}
            {!collapsed && (
                <div className="sidebar-footer">
                    <span>{__APP_VERSION__.startsWith('v') ? __APP_VERSION__ : `v${__APP_VERSION__}`} — M Soft</span>
                </div>
            )}
        </aside>
    );
};

export default Sidebar;
