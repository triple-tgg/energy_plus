import { createApp } from './config/app';
import express from 'express';
import path from 'path';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import pool from './config/database';
import { connectRedis, disconnectRedis, pubClient, REDIS_ENABLED } from './config/redis';
import { successResponse } from './utils/response';

// Import routes
import authRoutes from './modules/auth/auth.routes';
import usersRoutes from './modules/users/users.routes';
import sitesRoutes from './modules/sites/sites.routes';
import metersRoutes from './modules/meters/meters.routes';
import meterDataRoutes from './modules/meter-data/meterData.routes';
import companyRoutes from './modules/company/company.routes';
import alarmsRoutes from './modules/alarms/alarms.routes';
import billingRoutes from './modules/billing/billing.routes';
import dashboardRoutes from './modules/dashboard/dashboard.routes';
import redisPubsubRoutes from './modules/redis-pubsub/redisPubsub.routes';
import layoutRoutes from './modules/layouts/layouts.routes';
import reportsRoutes from './modules/reports/reports.routes';
import dataCleanupRoutes from './modules/data-cleanup/dataCleanup.routes';
import licenseRoutes from './modules/license/license.routes';
import exportsRoutes from './modules/exports/exports.routes';
import { autoSubscribeFromMeterTable, syncMeterSubscriptions } from './modules/redis-pubsub/redisPubsub.service';
import { ensureRealtimeIngestSchema } from './modules/redis-pubsub/ingest/schema';
import { startChannelDiscovery, stopChannelDiscovery } from './modules/redis-pubsub/ingest/discovery';
import { aggregationScheduler } from './modules/aggregation/aggregation.scheduler';
import { ensureAccessControlSchema } from './config/accessControl';
import { ensureMeterMasterData } from './config/meterMasterData';
import swaggerUi from 'swagger-ui-express';
import { swaggerDocument } from './config/swagger';
import { alertEngine } from './modules/alarms/alert-engine.service';
import { migrateAndSeed } from './scripts/migrate-and-seed';

const app = createApp();
const PORT = process.env.PORT || 3003;
const API_PREFIX = '/api/v1';

// Health check
app.get(`${API_PREFIX}/health`, async (req, res) => {
    const redisStatus = pubClient.isReady ? 'connected' : 'disconnected';
    try {
        const dbResult = await pool.query('SELECT NOW()');
        res.json(successResponse({
            status: redisStatus === 'connected' ? 'ok' : 'degraded',
            version: process.env.APP_VERSION || require('../package.json').version || '1.0.13',
            gitSha: process.env.GIT_SHA || 'unknown',
            timestamp: new Date().toISOString(),
            database: 'connected',
            dbTime: dbResult.rows[0].now,
            redis: redisStatus,
            redisHost: process.env.REDIS_HOST || 'localhost',
        }));
    } catch (error) {
        res.status(503).json(successResponse({
            status: 'error',
            timestamp: new Date().toISOString(),
            database: 'disconnected',
            redis: redisStatus,
        }));
    }
});

// Public version endpoint (no auth required)
app.get(`${API_PREFIX}/version`, (_req, res) => {
    res.json(successResponse({
        version: process.env.APP_VERSION || require('../package.json').version || '1.0.13',
        gitSha: process.env.GIT_SHA || 'unknown',
    }));
});

// API Routes
app.use(`${API_PREFIX}/auth`, authRoutes);
app.use(`${API_PREFIX}/users`, usersRoutes);
app.use(`${API_PREFIX}/sites`, sitesRoutes);
app.use(`${API_PREFIX}/meters`, metersRoutes);
app.use(`${API_PREFIX}/meter-data`, meterDataRoutes);
app.use(`${API_PREFIX}/company`, companyRoutes);
app.use(`${API_PREFIX}/alarms`, alarmsRoutes);
app.use(`${API_PREFIX}/billing`, billingRoutes);
app.use(`${API_PREFIX}/dashboard`, dashboardRoutes);
app.use(`${API_PREFIX}/redis`, redisPubsubRoutes);
app.use(`${API_PREFIX}/layouts`, layoutRoutes);
app.use(`${API_PREFIX}/reports`, reportsRoutes);
app.use(`${API_PREFIX}/data-cleanup`, dataCleanupRoutes);
app.use(`${API_PREFIX}/license`, licenseRoutes);
app.use(`${API_PREFIX}/exports`, exportsRoutes);

// Report API Documentation Aliases
app.get('/docs/reports', (_req, res) => res.redirect(`${API_PREFIX}/reports/docs`));
app.get('/reports/docs', (_req, res) => res.redirect(`${API_PREFIX}/reports/docs`));

// Swagger API Documentation
app.use(`${API_PREFIX}/docs`, swaggerUi.serve, swaggerUi.setup(swaggerDocument));
app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));



// Serve uploaded files statically
const uploadsPath = path.join(__dirname, '..', 'public/uploads');
app.use('/uploads', express.static(uploadsPath));

// ── Production: serve frontend static files ──
const frontendPath = path.join(__dirname, '..', 'public');
app.use(express.static(frontendPath));

// SPA fallback — any non-API route serves index.html
app.get(/^(?!\/api).*/, (req, res) => {
    const indexPath = path.join(frontendPath, 'index.html');
    res.sendFile(indexPath, (err) => {
        if (err) {
            // If frontend is not built (dev mode), fall through to 404
            res.status(404).json({ success: false, error: { message: 'Frontend not built. Run npm run build in frontend/' } });
        }
    });
});

// Error handling
app.use(notFoundHandler);
app.use(errorHandler);

// Start server immediately so healthchecks pass, then initialize schema, Redis, and background jobs
const startServer = async () => {
    let meterSubscriptionSyncTimer: NodeJS.Timeout | null = null;

    const server = app.listen(PORT, () => {
        console.log(`\n🚀 MSoft Energy Monitoring API Server running on port ${PORT}`);
        console.log(`📡 API Base URL: http://localhost:${PORT}${API_PREFIX}`);
        console.log(`📖 Swagger API Docs: http://localhost:${PORT}${API_PREFIX}/docs`);
        console.log(`📊 Report API Spec & Docs: http://localhost:${PORT}${API_PREFIX}/reports/docs`);
        console.log(`📄 Report OpenAPI JSON: http://localhost:${PORT}${API_PREFIX}/reports/openapi.json`);
        console.log(`💚 Health check: http://localhost:${PORT}${API_PREFIX}/health`);
        console.log(`📡 Redis Pub/Sub: http://localhost:${PORT}${API_PREFIX}/redis/channels\n`);
    });

    // Run schema checks, Redis, Aggregation Scheduler, and Alert Engine in the background
    void (async () => {
    // Check if database schema needs initialization (fresh deployment)
    try {
        const tableCheck = await pool.query("SELECT to_regclass('public.app_user') as has_app_user");
        if (!tableCheck.rows[0]?.has_app_user) {
            console.log('🔄 First run detected: initializing database schema & default seed data...');
            await migrateAndSeed(false);
            console.log('✅ Database schema and seed initialized successfully');
        }
    } catch (e: any) {
        console.warn('⚠️ Auto-migration check skipped:', e.message);
    }

    // Ensure meter table has all columns that services expect.
    // Safe to run every startup – use a 2s lock_timeout so ALTER TABLE never queues behind active queries and blocks traffic.
    const schemaClient = await pool.connect().catch(() => null);
    if (schemaClient) {
    try {
        await schemaClient.query(`SET lock_timeout = '2000'`);
        await schemaClient.query(`ALTER TABLE IF EXISTS meter ADD COLUMN IF NOT EXISTS phase VARCHAR(50)`);
        await schemaClient.query(`ALTER TABLE IF EXISTS meter ALTER COLUMN phase TYPE VARCHAR(50) USING phase::varchar`);
        await schemaClient.query(`ALTER TABLE IF EXISTS meter ADD COLUMN IF NOT EXISTS circuit VARCHAR(100)`);
        await schemaClient.query(`ALTER TABLE IF EXISTS meter ADD COLUMN IF NOT EXISTS floor VARCHAR(50)`);
        await schemaClient.query(`ALTER TABLE IF EXISTS meter ALTER COLUMN floor TYPE VARCHAR(50) USING floor::varchar`);
        await schemaClient.query(`ALTER TABLE IF EXISTS meter ADD COLUMN IF NOT EXISTS meter_group VARCHAR(100)`);
        await schemaClient.query(`ALTER TABLE IF EXISTS meter ADD COLUMN IF NOT EXISTS max_kwh DECIMAL(18,2)`);
        await schemaClient.query(`ALTER TABLE IF EXISTS meter ADD COLUMN IF NOT EXISTS subaddress INTEGER`);
        await schemaClient.query(`ALTER TABLE IF EXISTS meter ADD COLUMN IF NOT EXISTS converter VARCHAR(100)`);
        // Import template v2 columns: Multiply, Meter ID, IP Converter; datatype suffix of (Site EL)
        await schemaClient.query(`ALTER TABLE IF EXISTS meter ADD COLUMN IF NOT EXISTS multiply DECIMAL(12,4) DEFAULT 1`);
        await schemaClient.query(`ALTER TABLE IF EXISTS meter ADD COLUMN IF NOT EXISTS external_meter_id VARCHAR(50)`);
        await schemaClient.query(`ALTER TABLE IF EXISTS meter ADD COLUMN IF NOT EXISTS ip_converter VARCHAR(255)`);
        await schemaClient.query(`ALTER TABLE IF EXISTS meter ADD COLUMN IF NOT EXISTS redis_datatype VARCHAR(30)`);
        await schemaClient.query(`ALTER TABLE IF EXISTS meter ADD COLUMN IF NOT EXISTS lease_number VARCHAR(100)`);
        await schemaClient.query(`ALTER TABLE IF EXISTS meter ADD COLUMN IF NOT EXISTS vr_number VARCHAR(150)`);

        await schemaClient.query(`ALTER TABLE IF EXISTS sites ADD COLUMN IF NOT EXISTS site_name_th VARCHAR(200)`);
        await schemaClient.query(`ALTER TABLE IF EXISTS sites ADD COLUMN IF NOT EXISTS site_name_en VARCHAR(200)`);
        await schemaClient.query(`ALTER TABLE IF EXISTS buildings ADD COLUMN IF NOT EXISTS building_name_th VARCHAR(200)`);
        await schemaClient.query(`ALTER TABLE IF EXISTS buildings ADD COLUMN IF NOT EXISTS building_name_en VARCHAR(200)`);
        await schemaClient.query(`ALTER TABLE IF EXISTS buildings ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true`);

        await schemaClient.query(`ALTER TABLE IF EXISTS aggregation_job_runs ADD COLUMN IF NOT EXISTS job_name VARCHAR(100) NOT NULL DEFAULT 'job'`);
        await schemaClient.query(`ALTER TABLE IF EXISTS aggregation_job_runs ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'success'`);
        await schemaClient.query(`ALTER TABLE IF EXISTS aggregation_job_runs ADD COLUMN IF NOT EXISTS rows_read INTEGER DEFAULT 0`);
        await schemaClient.query(`ALTER TABLE IF EXISTS aggregation_job_runs ADD COLUMN IF NOT EXISTS rows_written INTEGER DEFAULT 0`);
        await schemaClient.query(`ALTER TABLE IF EXISTS aggregation_job_runs ADD COLUMN IF NOT EXISTS rows_skipped INTEGER DEFAULT 0`);
        await schemaClient.query(`ALTER TABLE IF EXISTS aggregation_job_runs ADD COLUMN IF NOT EXISTS bucket_start TIMESTAMPTZ`);
        await schemaClient.query(`ALTER TABLE IF EXISTS aggregation_job_runs ADD COLUMN IF NOT EXISTS bucket_end TIMESTAMPTZ`);
        await schemaClient.query(`ALTER TABLE IF EXISTS aggregation_job_runs ADD COLUMN IF NOT EXISTS error_message TEXT`);
        await schemaClient.query(`ALTER TABLE IF EXISTS aggregation_job_runs ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ DEFAULT NOW()`);
        await schemaClient.query(`ALTER TABLE IF EXISTS aggregation_job_runs ADD COLUMN IF NOT EXISTS finished_at TIMESTAMPTZ`);

        // Layouts & Layout points schema resiliency
        await schemaClient.query(`
            CREATE TABLE IF NOT EXISTS layouts (
                id SERIAL PRIMARY KEY,
                name VARCHAR(255) NOT NULL,
                image_name VARCHAR(255),
                image_url TEXT,
                position VARCHAR(100),
                site_id INTEGER REFERENCES sites(site_id) ON DELETE SET NULL,
                building_id INTEGER REFERENCES buildings(building_id) ON DELETE SET NULL,
                floor VARCHAR(50),
                created_at TIMESTAMPTZ DEFAULT NOW(),
                updated_at TIMESTAMPTZ DEFAULT NOW()
            )
        `);
        await schemaClient.query(`ALTER TABLE IF EXISTS layouts ADD COLUMN IF NOT EXISTS site_id INTEGER REFERENCES sites(site_id) ON DELETE SET NULL`);
        await schemaClient.query(`ALTER TABLE IF EXISTS layouts ADD COLUMN IF NOT EXISTS building_id INTEGER REFERENCES buildings(building_id) ON DELETE SET NULL`);
        await schemaClient.query(`ALTER TABLE IF EXISTS layouts ADD COLUMN IF NOT EXISTS floor VARCHAR(50)`);

        await schemaClient.query(`
            CREATE TABLE IF NOT EXISTS layout_points (
                id SERIAL PRIMARY KEY,
                layout_id INTEGER REFERENCES layouts(id) ON DELETE CASCADE,
                point_type VARCHAR(50) NOT NULL,
                label VARCHAR(200),
                x_percent DECIMAL(8,4) NOT NULL,
                y_percent DECIMAL(8,4) NOT NULL,
                meter_id INTEGER REFERENCES meter(meter_id),
                config JSONB DEFAULT \x27{}\x27,
                created_at TIMESTAMPTZ DEFAULT NOW(),
                updated_at TIMESTAMPTZ DEFAULT NOW()
            )
        `);
    } catch (e: any) {
        console.warn('⚠️  Schema patch (meter columns) skipped:', e.message);
    } finally {
        await schemaClient.query(`RESET lock_timeout`).catch(() => {});
        schemaClient.release();
    }
    }

    await ensureMeterMasterData();
    await ensureAccessControlSchema();
    try {
        await ensureRealtimeIngestSchema();
    } catch (e: any) {
        console.warn('⚠️  Realtime ingest schema patch skipped:', e.message);
    }

    if (REDIS_ENABLED) {
            try {
                await connectRedis();
                console.log('📡 Redis Pub/Sub ready');

                // Auto-subscribe to channels from Meter table
                await autoSubscribeFromMeterTable();
                const syncIntervalMs = parseInt(process.env.REDIS_SUBSCRIPTION_SYNC_MS || '30000', 10);
                meterSubscriptionSyncTimer = setInterval(() => {
                    syncMeterSubscriptions().catch((error: any) => {
                        console.error('❌ Periodic Redis subscription sync failed:', error.message);
                    });
                }, syncIntervalMs);
                meterSubscriptionSyncTimer.unref();

                // Auto-discovery of new channels (stats only; no data stored until linked to a meter)
                try {
                    await startChannelDiscovery();
                } catch (error: any) {
                    console.warn('⚠️  Redis channel discovery failed to start:', error.message);
                }
            } catch (error) {
                console.warn('⚠️  Redis connection failed, server will start without Redis');
            }
        } else {
            console.log('⏸️  Redis is DISABLED (REDIS_ENABLED=false)');
        }

        try {
            await aggregationScheduler.start();
        } catch (error: any) {
            console.warn('⚠️  Aggregation scheduler failed to start:', error.message);
        }

        try {
            alertEngine.start();
        } catch (error: any) {
            console.warn('⚠️  Alert Engine failed to start:', error.message);
        }
    })();

    // Graceful shutdown
    const shutdown = async () => {
        console.log('\n🔄 Shutting down gracefully...');
        aggregationScheduler.stop();
        alertEngine.stop();
        if (meterSubscriptionSyncTimer) clearInterval(meterSubscriptionSyncTimer);
        await stopChannelDiscovery();
        await disconnectRedis();
        server.close(() => {
            console.log('👋 Server closed');
            process.exit(0);
        });
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
};

startServer();

export default app;
