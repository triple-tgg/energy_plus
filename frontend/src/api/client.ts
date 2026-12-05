import axios from 'axios';

const API_BASE = import.meta.env.VITE_API_URL || '/api/v1';

const api = axios.create({
    baseURL: API_BASE,
    headers: { 'Content-Type': 'application/json' },
});

// JWT interceptor
api.interceptors.request.use((config) => {
    const token = localStorage.getItem('accessToken');
    if (token) {
        config.headers.Authorization = `Bearer ${token}`;
    }
    const selectedSiteId = localStorage.getItem('selectedSiteId');
    if (selectedSiteId && selectedSiteId !== 'all') {
        if (config.params?.siteId === undefined) {
            config.params = { ...config.params, siteId: selectedSiteId };
        }
    }
    return config;
});

api.interceptors.response.use(
    (response) => response,
    (error) => {
        if (error.response?.status === 401) {
            localStorage.removeItem('accessToken');
            localStorage.removeItem('user');
            window.location.href = '/login';
        }
        return Promise.reject(error);
    }
);

export default api;

// Auth
export const authApi = {
    login: (data: { username: string; password: string }) => api.post('/auth/login', data),
    me: () => api.get('/auth/me'),
    refresh: (refreshToken: string) => api.post('/auth/refresh', { refreshToken }),
    changePassword: (data: { currentPassword: string; newPassword: string }) => api.post('/auth/change-password', data),
    updateProfile: (data: { displayName?: string; email?: string }) => api.put('/auth/profile', data),
};

// Users
export const usersApi = {
    getAll: (params?: any) => api.get('/users', { params }),
    getById: (id: number) => api.get(`/users/${id}`),
    create: (data: any) => api.post('/users', data),
    update: (id: number, data: any) => api.put(`/users/${id}`, data),
    delete: (id: number) => api.delete(`/users/${id}`),
    getGroups: (params?: any) => api.get('/users/groups/list', { params }),
    createGroup: (data: any) => api.post('/users/groups', data),
    updateGroup: (id: number, data: any) => api.put(`/users/groups/${id}`, data),
    deleteGroup: (id: number) => api.delete(`/users/groups/${id}`),
    resetPassword: (id: number, data: { password: string }) => api.post(`/users/${id}/reset-password`, data),
    getGroupPermissions: (id: number) => api.get(`/users/groups/${id}/permissions`),
    updateGroupPermissions: (id: number, data: { permissions: any[] }) => api.put(`/users/groups/${id}/permissions`, data),
};

// Sites
export const sitesApi = {
    getAll: (params?: any) => api.get('/sites', { params }),
    getById: (id: number) => api.get(`/sites/${id}`),
    getHierarchy: (id: number) => api.get(`/sites/${id}/hierarchy`),
    create: (data: any) => api.post('/sites', data),
    update: (id: number, data: any) => api.put(`/sites/${id}`, data),
    delete: (id: number) => api.delete(`/sites/${id}`),
    getSiteUsers: (id: number) => api.get(`/sites/${id}/users`),
    updateSiteUsers: (id: number, data: { userIds: number[] }) => api.put(`/sites/${id}/users`, data),
    getBuildings: (siteId: number, params?: any) => api.get(`/sites/${siteId}/buildings`, { params }),
    getAllBuildings: (params?: any) => api.get('/sites/buildings/list', { params }),
    createBuilding: (data: any) => api.post('/sites/buildings', data),
    updateBuilding: (id: number, data: any) => api.put(`/sites/buildings/${id}`, data),
    deleteBuilding: (id: number) => api.delete(`/sites/buildings/${id}`),
    getZones: (params?: any) => api.get('/sites/zones/list', { params }),
    createZone: (data: any) => api.post('/sites/zones', data),
    updateZone: (id: number, data: any) => api.put(`/sites/zones/${id}`, data),
    deleteZone: (id: number) => api.delete(`/sites/zones/${id}`),
};

// Meters
export const metersApi = {
    getAll: (params?: any) => api.get('/meters', { params }),
    getById: (id: number) => api.get(`/meters/${id}`),
    create: (data: any) => api.post('/meters', data),
    update: (id: number, data: any) => api.put(`/meters/${id}`, data),
    delete: (id: number) => api.delete(`/meters/${id}`),
    importMeters: (data: any[]) => api.post('/meters/import', data),
    addManualReading: (id: number, data: { dateKeep: string; value: number }) => api.post(`/meters/${id}/manual-reading`, data),
    getRecentReadings: (id: number, limit?: number) => api.get(`/meters/${id}/recent-readings`, { params: { limit } }),
    getBrands: (params?: any) => api.get('/meters/brands/list', { params }),
    createBrand: (data: any) => api.post('/meters/brands', data),
    updateBrand: (id: number, data: any) => api.put(`/meters/brands/${id}`, data),
    deleteBrand: (id: number) => api.delete(`/meters/brands/${id}`),
    getTypes: (params?: any) => api.get('/meters/types/list', { params }),
    createType: (data: any) => api.post('/meters/types', data),
    updateType: (id: number, data: any) => api.put(`/meters/types/${id}`, data),
    deleteType: (id: number) => api.delete(`/meters/types/${id}`),
    getSubTypes: (params?: any) => api.get('/meters/sub-types/list', { params }),
    createSubType: (data: any) => api.post('/meters/sub-types', data),
    updateSubType: (id: number, data: any) => api.put(`/meters/sub-types/${id}`, data),
    deleteSubType: (id: number) => api.delete(`/meters/sub-types/${id}`),
    getLoops: (params?: any) => api.get('/meters/loops/list', { params }),
    createLoop: (data: any) => api.post('/meters/loops', data),
    updateLoop: (id: number, data: any) => api.put(`/meters/loops/${id}`, data),
    deleteLoop: (id: number) => api.delete(`/meters/loops/${id}`),
    getEnergyValues: () => api.get('/meters/energy-values'),
};

// Meter Data
export const meterDataApi = {
    getRealtime: (params?: any) => api.get('/meter-data/realtime', { params }),
    getHistory: (params?: any) => api.get('/meter-data/history', { params }),
    getDaily: (params?: any) => api.get('/meter-data/daily', { params }),
    getMonthly: (params?: any) => api.get('/meter-data/monthly', { params }),
};

// Company
export const companyApi = {
    get: () => api.get('/company'),
    update: (data: any) => api.put('/company', data),
};

// Alarms
export const alarmsApi = {
    getConfigs: (params?: any) => api.get('/alarms/configs', { params }),
    createConfig: (data: any) => api.post('/alarms/configs', data),
    importConfigs: (data: any[]) => api.post('/alarms/configs/import', data),
    updateConfig: (id: number, data: any) => api.put(`/alarms/configs/${id}`, data),
    deleteConfig: (id: number) => api.delete(`/alarms/configs/${id}`),
    getGroups: (params?: any) => api.get('/alarms/groups', { params }),
    createGroup: (data: any) => api.post('/alarms/groups', data),
    updateGroup: (id: number, data: any) => api.put(`/alarms/groups/${id}`, data),
    deleteGroup: (id: number) => api.delete(`/alarms/groups/${id}`),
    testGroup: (id: number) => api.post(`/alarms/groups/${id}/test`),
    testGroupEmail: (id: number) => api.post(`/alarms/groups/${id}/test-email`),
    detectChats: (token: string) => api.post('/alarms/telegram/chats', { token }),
    triggerCheck: () => api.post('/alarms/trigger-check'),
    getRecentAlerts: (minutes?: number) => api.get('/alarms/recent-alerts', { params: { minutes } }),
    getRecentMeterData: (meterId: number) => api.get(`/alarms/meter-data/${meterId}/recent`),
};

// Billing
export const billingApi = {
    getConfigs: (params?: any) => api.get('/billing/configs', { params }),
    createConfig: (data: any) => api.post('/billing/configs', data),
    updateConfig: (id: number, data: any) => api.put(`/billing/configs/${id}`, data),
    deleteConfig: (id: number) => api.delete(`/billing/configs/${id}`),
    getSettings: () => api.get('/billing/settings'),
    updateSettings: (data: { cutoffDay: number | null }) => api.put('/billing/settings', data),
    getDemandConfigs: (params?: any) => api.get('/billing/demand', { params }),
    createDemandConfig: (data: any) => api.post('/billing/demand', data),
    updateDemandConfig: (id: number, data: any) => api.put(`/billing/demand/${id}`, data),
    deleteDemandConfig: (id: number) => api.delete(`/billing/demand/${id}`),
    getTouConfigs: (params?: any) => api.get('/billing/tou-configs', { params }),
    getCurrentTouConfig: (params?: any) => api.get('/billing/tou-configs/current', { params }),
    createTouConfig: (data: any) => api.post('/billing/tou-configs', data),
    updateTouConfig: (id: number, data: any) => api.put(`/billing/tou-configs/${id}`, data),
    deleteTouConfig: (id: number) => api.delete(`/billing/tou-configs/${id}`),
};

// Dashboard
export const dashboardApi = {
    getZoneDashboard: (params?: any) => api.get('/dashboard/zone', { params }),
    getZoneConsumption: (params?: any) => api.get('/dashboard/zone-consumption', { params }),
    getMdbConsumption: (params?: any) => api.get('/dashboard/mdb-consumption', { params }),
    getDemand: (params?: any) => api.get('/dashboard/demand', { params }),
    getDemandMonthly: (params?: any) => api.get('/dashboard/demand-monthly', { params }),
    getConsumptionTable: (params?: any) => api.get('/dashboard/consumption-table', { params }),
    getConsumptionMeters: (params?: any) => api.get('/dashboard/consumption-meters', { params }),
};

// Reports
export const reportsApi = {
    getEnergyConsumption: (params?: any) => api.get('/reports/energy-consumption', { params }),
    getEnergyMonthly: (params?: any) => api.get('/reports/energy-monthly', { params }),
    getTouReport: (params?: any) => api.get('/reports/tou', { params }),
    getTouMonthly: (params?: any) => api.get('/reports/tou-monthly', { params }),
    getHistory: (params?: any) => api.get('/reports/history', { params }),
    getComparison: (params?: any) => api.get('/reports/comparison', { params }),
    getAlarms: (params?: any) => api.get('/reports/alarms', { params }),
    acknowledgeAlarm: (id: number) => api.put(`/reports/alarms/${id}/acknowledge`),
    clearAlarms: (params?: any) => api.post('/reports/alarms/clear', {}, { params }),
    exportExcel: (reportType: string, params?: any) => api.get(`/reports/${reportType}/export/excel`, { params, responseType: 'blob' }),
    exportText: (reportType: string, params?: any) => api.get(`/reports/${reportType}/export/text`, { params, responseType: 'blob' }),
};

// Layouts
export const layoutsApi = {
    getAll: (params?: any) => api.get('/layouts', { params }),
    getById: (id: number) => api.get(`/layouts/${id}`),
    create: (data: FormData) => api.post('/layouts', data, { headers: { 'Content-Type': 'multipart/form-data' } }),
    update: (id: number, data: FormData) => api.put(`/layouts/${id}`, data, { headers: { 'Content-Type': 'multipart/form-data' } }),
    delete: (id: number) => api.delete(`/layouts/${id}`),
    // Points
    getPoints: (id: number) => api.get(`/layouts/${id}/points`),
    savePoints: (id: number, points: any[]) => api.put(`/layouts/${id}/points`, { points }),
    addPoint: (id: number, data: any) => api.post(`/layouts/${id}/points`, data),
    updatePoint: (id: number, pointId: number, data: any) => api.put(`/layouts/${id}/points/${pointId}`, data),
    deletePoint: (id: number, pointId: number) => api.delete(`/layouts/${id}/points/${pointId}`),
};

// Export Settings
export const exportApi = {
    getAll: (params?: any) => api.get('/exports', { params }),
    getById: (id: number) => api.get(`/exports/${id}`),
    create: (data: any) => api.post('/exports', data),
    update: (id: number, data: any) => api.put(`/exports/${id}`, data),
    delete: (id: number) => api.delete(`/exports/${id}`),
};

// Demand Peak
export const demandPeakApi = {
    getData: (params?: any) => api.get('/demand-peak', { params }),
    getCurrent: (params?: any) => api.get('/demand-peak/current', { params }),
};

// Realtime Monitoring
export const realtimeApi = {
    getLatest: (params?: any) => api.get('/redis/latest', { params }),
    getHistory: (params?: any) => api.get('/redis/history', { params }),
    getMeterHistory: (params: { meterId: number; minutes?: number }) => api.get('/redis/meter-history', { params }),
    getAlerts: (params?: any) => api.get('/redis/alerts', { params }),
    getChannels: () => api.get('/redis/channels'),
};

// Power Quality (Harmonic dashboard)
export type PowerQualitySourceParams = { siteId: number; addressId: number };
export const powerQualityApi = {
    getSources: (params?: { days?: number; filterSiteId?: number }) => api.get('/redis/power-quality/sources', { params }),
    getLatest: (params: PowerQualitySourceParams) => api.get('/redis/power-quality/latest', { params }),
    getHarmonicsHistory: (params: PowerQualitySourceParams & { datatype: string; hours?: number }) =>
        api.get('/redis/power-quality/harmonics-history', { params }),
    getThdHistory: (params: PowerQualitySourceParams & { hours?: number }) =>
        api.get('/redis/power-quality/thd-history', { params }),
};

// Redis channel auto-discovery (Admin)
export const redisDiscoveryApi = {
    list: () => api.get('/redis/discovery'),
    summary: () => api.get('/redis/discovery/summary'),
    sample: (channel: string) => api.get('/redis/discovery/sample', { params: { channel } }),
    searchMeters: (q: string) => api.get('/redis/discovery/meters', { params: { q } }),
    link: (baseChannel: string, meterId: number) => api.post('/redis/discovery/link', { baseChannel, meterId }),
    unlink: (meterId: number) => api.post('/redis/discovery/unlink', { meterId }),
    ignore: (baseChannel: string, ignored: boolean) => api.post('/redis/discovery/ignore', { baseChannel, ignored }),
};

// Data Cleanup (Admin)
export const dataCleanupApi = {
    getRealtimeStats: () => api.get('/data-cleanup/realtime-stats'),
    purgeRealtime: (retentionHours: number) => api.post('/data-cleanup/purge-realtime', { retentionHours }),
};

// License & Meter Quota
export const licenseApi = {
    getStatus: () => api.get('/license/status'),
    verify: (licenseKey: string) => api.post('/license/verify', { licenseKey }),
    activate: (licenseKey: string) => api.post('/license/activate', { licenseKey }),
};
