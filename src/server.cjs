// src/server.cjs – main Express server entry point
require('dotenv').config();
const express  = require('express');
const path     = require('path');
const cors     = require('cors');
const helmet   = require('helmet');
const app      = express();
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  hsts: false
}));
app.use((req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  next();
});
app.use(['/api', '/health'], (req, res, next) => {
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  next();
});

const { validateEnvironmentIsolation } = require('./config/envValidator.cjs');
const { connectDB } = require('./models/database.cjs');

validateEnvironmentIsolation();
connectDB().catch(err => console.warn('[Database] Initial connection warning:', err.message));

const productionAllowedOrigins = [
  'https://www.avanifinserv.com',
  'https://avanifinserv.com',
  'https://api.avanifinserv.com'
];
const devAllowedOrigins = [
  'http://localhost:5173',
  'http://localhost:3000',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:3000'
];

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (
      productionAllowedOrigins.includes(origin) ||
      /^https:\/\/avani-loan-service-fy-26-27(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(origin)
    ) {
      return callback(null, true);
    }
    if (process.env.NODE_ENV !== 'production' && devAllowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'Cookie', 'X-Avani-Portal-Csrf', 'X-Service-Auth', 'X-Service-Id', 'X-Service-Timestamp', 'X-Service-Signature', 'X-Key-Id', 'X-Correlation-Id', 'X-Idempotency-Key']
}));
app.use(express.json({
  limit: '20mb',
  verify: (req, res, buf) => {
    req.rawBody = buf;
  }
}));
app.use(express.urlencoded({
  extended: true,
  limit: '20mb',
  verify: (req, res, buf) => {
    if (!req.rawBody) req.rawBody = buf;
  }
}));
// Graceful JSON parse error handler (returns 400 instead of unhandled crash)
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ success: false, error: 'Malformed JSON payload' });
  }
  next(err);
});
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(path.join(__dirname, '../dist')));

const { router: whatsappWebhookRouter } = require('./routes/whatsappWebhookController.cjs');
app.use('/api/whatsapp-webhook', whatsappWebhookRouter);

const eligibilityRouter = require('./routes/eligibility.cjs');
app.use('/api/eligibility', eligibilityRouter);

const authRouter = require('./routes/auth.cjs');
app.use('/api/auth', authRouter);

const omnidmRouter = require('./services/omnidmService.cjs');
app.use('/api/omnidm', omnidmRouter);

const crmRouter = require('./routes/crm.cjs');
app.use('/api/crm', crmRouter);

const whatsappRouter = require('./routes/whatsapp.cjs');
app.use('/api/whatsapp', whatsappRouter);

const formTrackingRouter = require('./routes/formTracking.cjs');
app.use('/api/lead', formTrackingRouter);
app.use('/api/marketing', formTrackingRouter);

const documentPortalRoutes = require('./routes/documentPortalRoutes.cjs');
app.use('/api/documents', documentPortalRoutes);

const metaWebhooks = require('./routes/metaWebhooks.cjs');
app.use('/api/meta', metaWebhooks);

// Calculator authentication now exports both its Express router and the
// session verifier used by the protected FOIR assessment endpoint.
const { router: calculatorAuthRouter } = require('./routes/calculatorAuth.cjs');
app.use('/api/calculator-auth', calculatorAuthRouter);

// ── CANONICAL PRIVATE PORTAL AUTHENTICATION & MODULES (Phase 10A.13B) ──
// Mounts ESM handlers (api/portal/auth.js, builders.js, institutional.js)
// backed by PortalAuthStore (scrypt + PortalSessionStore + 5-role RBAC).
let _canonicalPortalHandlersPromise = null;
function getCanonicalPortalHandlers() {
  if (!_canonicalPortalHandlersPromise) {
    _canonicalPortalHandlersPromise = Promise.all([
      import('../api/portal/auth.js'),
      import('../api/portal/builders.js'),
      import('../api/portal/institutional.js')
    ]).then(([authMod, buildersMod, instMod]) => ({
      authHandler: authMod.default,
      buildersHandler: buildersMod.default,
      institutionalHandler: instMod.default
    }));
  }
  return _canonicalPortalHandlersPromise;
}

app.all('/api/portal/auth', async (req, res, next) => {
  try {
    const { authHandler } = await getCanonicalPortalHandlers();
    return await authHandler(req, res);
  } catch (err) {
    return next(err);
  }
});

app.all('/api/portal/builders', async (req, res, next) => {
  try {
    const { buildersHandler } = await getCanonicalPortalHandlers();
    return await buildersHandler(req, res);
  } catch (err) {
    return next(err);
  }
});

app.all('/api/portal/institutional', async (req, res, next) => {
  try {
    const { institutionalHandler } = await getCanonicalPortalHandlers();
    return await institutionalHandler(req, res);
  } catch (err) {
    return next(err);
  }
});

// Test-only session expiry helper (strictly disabled outside E2E_TEST_MODE=true and in production)
if (process.env.E2E_TEST_MODE === 'true' && process.env.NODE_ENV !== 'production') {
  app.post('/api/portal/e2e-expire-session', async (req, res) => {
    try {
      const { defaultPortalAuth } = await import('./lib/portalAuth.js');
      const cookieHeader = req.headers?.cookie || '';
      const match = cookieHeader.match(/avani_portal_sid=([a-f0-9]+)/);
      const sid = match ? match[1] : null;
      if (!sid) return res.status(400).json({ ok: false, error: 'NO_SID' });
      const session = await defaultPortalAuth._store.get(sid);
      if (!session) return res.status(404).json({ ok: false, error: 'SESSION_NOT_FOUND' });
      session.expiresAt = Date.now() - 1000;
      session.lastActivityAt = Date.now() - 3600 * 1000;
      session.createdAt = Date.now() - 9 * 3600 * 1000;
      await defaultPortalAuth._store.set(sid, session, 60);
      return res.status(200).json({ ok: true, expired: true });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });
}

// ── AVANI UNIFIED BUSINESS GROWTH & LEAD MANAGEMENT PORTAL ──
const portalAuthRouter = require('./routes/portalAuthRoutes.cjs');
app.use('/api/portal/auth', portalAuthRouter);

const builderPortalRouter = require('./routes/builderPortalRoutes.cjs');
app.use('/api/portal/builder', builderPortalRouter);

const educationPortalRouter = require('./routes/educationPortalRoutes.cjs');
app.use('/api/portal/education', educationPortalRouter);

const unifiedPortalRouter = require('./routes/unifiedPortalRoutes.cjs');
app.use('/api/portal/dashboard', unifiedPortalRouter);

const portalTemplatesRouter = require('./routes/portalTemplatesRoutes.cjs');
app.use('/api/portal/templates', portalTemplatesRouter);

const portalCampaignsRouter = require('./routes/portalCampaignsRoutes.cjs');
app.use('/api/portal/campaigns', portalCampaignsRouter);

const portalLeadsRouter = require('./routes/portalLeadsRoutes.cjs');
app.use('/api/portal/leads', portalLeadsRouter);

const publicEnquiryRouter = require('./routes/publicEnquiryRoutes.cjs');
app.use('/api/portal/public', publicEnquiryRouter);

const portalIntegrationsRouter = require('./routes/portalIntegrationsRoutes.cjs');
app.use('/api/portal/integrations', portalIntegrationsRouter);
app.use('/api/cms', require('./routes/cmsRoutes.cjs'));

// Health check endpoints for container and API gateways
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'avani-loan-services-api',
    timestamp: new Date().toISOString()
  });
});

app.get('/api/health', async (req, res) => {
  const mongoose = require('mongoose');
  let dbStatus = 'disconnected';
  let isHealthy = false;

  if (mongoose.connection && mongoose.connection.readyState === 1 && mongoose.connection.db) {
    let pingTimer;
    try {
      await Promise.race([
        mongoose.connection.db.admin().ping(),
        new Promise((_, reject) => {
          pingTimer = setTimeout(() => reject(new Error('ping_timeout')), 2000);
          if (pingTimer.unref) pingTimer.unref();
        })
      ]);
      dbStatus = 'connected';
      isHealthy = true;
    } catch {
      dbStatus = 'ping_failed';
      isHealthy = false;
    } finally {
      if (pingTimer) clearTimeout(pingTimer);
    }
  }

  const isProduction = process.env.NODE_ENV === 'production';
  const statusCode = (isProduction && !isHealthy) ? 503 : 200;

  return res.status(statusCode).json({
    status: isHealthy ? 'ok' : 'degraded',
    service: 'avani-loan-services-api',
    database: dbStatus,
    timestamp: new Date().toISOString()
  });
});

app.get('/api/portal/health', async (req, res) => {
  const portalDb = require('./models/portalDatabase.cjs');
  const mongoose = require('mongoose');
  let isAtlas = false;
  let dbStatus = 'disconnected';

  if (portalDb.isMongoConnected && mongoose.connection && mongoose.connection.readyState === 1) {
    try {
      await mongoose.connection.db.admin().ping();
      dbStatus = 'connected';
      isAtlas = true;
    } catch (err) {
      dbStatus = 'ping_failed';
      isAtlas = false;
    }
  }

  const isProduction = process.env.NODE_ENV === 'production';
  const statusCode = (isProduction && !isAtlas) ? 503 : 200;

  return res.status(statusCode).json({
    status: isAtlas ? 'ok' : 'degraded',
    service: 'avani-loan-services-portal',
    storage_engine: isAtlas ? 'mongodb_atlas' : 'in_memory_safeguard',
    database: dbStatus,
    timestamp: new Date().toISOString()
  });
});

// Global Express error handler for status propagation (e.g. 503 storage unavailable)
app.use((err, req, res, next) => {
  const status = err.statusCode || err.status || 500;
  if (res.headersSent) return next(err);
  const safeError = (status >= 500 && process.env.NODE_ENV === 'production') ? 'Internal Server Error' : (err.message || 'Internal Server Error');
  return res.status(status).json({
    success: false,
    error: safeError
  });
});

app.use('/api', (req, res) => {
  return res.status(404).json({
    success: false,
    error: 'API endpoint not found'
  });
});

app.use((req, res) => {
  res.sendFile(path.join(__dirname, '../dist', 'index.html'));
});

if (!process.env.VERCEL) {
  const PORT = process.env.PORT || 3001; // Default to port 3001 to prevent collision with CRM on port 3000
  const HOST = process.env.HOST || '127.0.0.1';
  if (require.main === module) {
    const { startRetentionCron } = require('./cron/retention.cjs');
    startRetentionCron();
    app.listen(PORT, HOST, () => console.log(`✅ Server running on http://${HOST}:${PORT}`));
  }
}

const { shutdownAllRateLimitStores } = require('./lib/rateLimitRegistry.cjs');
const { stopRetentionCron } = require('./cron/retention.cjs');

async function stopServer(httpServer) {
  const errors = [];
  stopRetentionCron();
  if (httpServer && typeof httpServer.close === 'function') {
    try {
      if (typeof httpServer.closeAllConnections === 'function') {
        httpServer.closeAllConnections();
      }
      await new Promise((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    } catch (err) {
      errors.push(err);
    }
  }
  try {
    await shutdownAllRateLimitStores();
  } catch (err) {
    errors.push(err);
  }
  if (errors.length > 0) {
    throw errors[0];
  }
}

app.stopServer = stopServer;
module.exports = app;
