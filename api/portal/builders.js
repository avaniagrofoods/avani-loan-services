import { createRequire } from 'module';
import { defaultPortalAuth, requirePortalPermission, PERMISSIONS } from '../../src/lib/portalAuth.js';
import { validateBuilderEnquiry } from '../../src/lib/buildersInstitutional.js';

const require = createRequire(import.meta.url);

let _portalDb = null;
function getPortalDb() {
  if (!_portalDb) {
    _portalDb = require('../../src/models/portalDatabase.cjs');
  }
  return _portalDb;
}

const BUILDER_SORT_ALLOWLIST = new Set([
  'builder_id',
  'company_name',
  'city',
  'state',
  'verification_status',
  'outreach_readiness',
  'qualification_score',
  'created_at',
  'updated_at'
]);

const ACTIVE_OUTREACH_STATUSES = new Set([
  'APPROVED FOR IMMEDIATE OUTREACH',
  'APPROVED AFTER CONTACT CONFIRMATION'
]);

function parsePagination(pageRaw, limitRaw, defaultLimit = 20, maxLimit = 100) {
  const parsedPage = Number.parseInt(String(pageRaw ?? '1'), 10);
  const parsedLimit = Number.parseInt(String(limitRaw ?? defaultLimit), 10);
  const page = Number.isInteger(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
  const limit = Number.isInteger(parsedLimit) && parsedLimit >= 1 ? Math.min(parsedLimit, maxLimit) : defaultLimit;
  return { page, limit };
}

function projectBuilderRecord(b) {
  const dmName = String(b.decision_maker_name || b.key_decision_maker_name || '').trim();
  const isVerifiedDm =
    String(b.verification_status || '').trim().toLowerCase() === 'verified' &&
    Boolean(dmName) &&
    !String(b.decision_maker_category || '').toUpperCase().includes('UNVERIFIED') &&
    !String(b.decision_maker_category || '').toUpperCase().includes('NOT VERIFIED');

  return {
    builder_id: b.builder_id || '',
    company_name: b.company_name || '',
    brand_name: b.brand_name || '',
    legal_entity_name: b.legal_entity_name || '',
    city: b.city || '',
    locality: b.locality || '',
    state: b.state || 'Maharashtra',
    company_category: b.company_category || '',
    residential_project_count: Number.isFinite(Number(b.residential_project_count)) ? Number(b.residential_project_count) : null,
    contact_person: isVerifiedDm ? dmName : '',
    contact_designation: isVerifiedDm ? (b.executive_designation || '') : '',
    official_email: b.official_email || b.sales_email || b.general_email || '',
    official_telephone: b.official_telephone || '',
    corporate_website: b.corporate_website || '',
    maharera_registration: b.maharera_registration || '',
    maharera_classification: b.maharera_classification || '',
    qualification_score: Number.isFinite(Number(b.qualification_score)) ? Number(b.qualification_score) : null,
    qualification_grade: b.qualification_grade || '',
    verification_status: b.verification_status || 'Unverified_Pending',
    outreach_readiness: b.outreach_readiness || 'PENDING',
    record_status: ACTIVE_OUTREACH_STATUSES.has(b.outreach_readiness) ? 'Active' : 'Inactive',
    created_at: b.created_at || null,
    updated_at: b.updated_at || b.reconciled_at || null
  };
}

function computeBuilderMetrics(records) {
  const seen = new Set();
  const unique = [];
  for (const r of records) {
    if (r && r.builder_id && !seen.has(r.builder_id)) {
      seen.add(r.builder_id);
      unique.push(r);
    }
  }

  const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
  let verified = 0;
  let pendingVerification = 0;
  let disqualified = 0;
  let active = 0;
  let inactive = 0;
  let immediateOutreach = 0;
  let afterContactConfirmation = 0;
  let researchRequired = 0;
  let recentlyAdded = 0;

  for (const b of unique) {
    const vStatus = String(b.verification_status || '').trim();
    if (vStatus === 'Verified') verified += 1;
    else if (vStatus === 'Disqualified') disqualified += 1;
    else pendingVerification += 1;

    const readiness = String(b.outreach_readiness || '').trim();
    if (ACTIVE_OUTREACH_STATUSES.has(readiness)) {
      active += 1;
    } else {
      inactive += 1;
    }

    if (readiness === 'APPROVED FOR IMMEDIATE OUTREACH') immediateOutreach += 1;
    else if (readiness === 'APPROVED AFTER CONTACT CONFIRMATION') afterContactConfirmation += 1;
    else if (readiness === 'RESEARCH REQUIRED') researchRequired += 1;

    if (b.created_at) {
      const ts = Date.parse(b.created_at);
      if (!Number.isNaN(ts) && ts >= thirtyDaysAgo) recentlyAdded += 1;
    }
  }

  return {
    totalBuilders: unique.length,
    activeBuilders: active,
    inactiveBuilders: inactive,
    verifiedBuilders: verified,
    pendingVerification,
    disqualifiedBuilders: disqualified,
    immediateOutreach,
    afterContactConfirmation,
    researchRequired,
    recentlyAdded
  };
}

export function createBuildersPortalHandler(authStore = defaultPortalAuth, options = {}) {
  const getDb = options.getDb || getPortalDb;

  return async function handler(req, res) {
    if (req.method === 'GET') {
      const action = req.query?.action || 'list';
      const perm = action === 'export' ? PERMISSIONS.BUILDERS_EXPORT : PERMISSIONS.BUILDERS_READ;
      const session = await requirePortalPermission(authStore, perm, { requireCsrf: false })(req, res);
      if (!session) return;

      let rawRecords;
      try {
        const db = getDb();
        if (!db || typeof db.getAll !== 'function') {
          throw new Error('Portal database unavailable');
        }
        rawRecords = db.getAll('builder_companies');
      } catch {
        return res.status(503).json({
          ok: false,
          error: 'DATABASE_UNAVAILABLE',
          message: 'Unable to query Builder database at this time.'
        });
      }

      const safeRaw = Array.isArray(rawRecords) ? rawRecords : [];
      let atlasConnected = false;
      try {
        const db = getDb();
        atlasConnected = Boolean(db && db.isMongoConnected);
      } catch {
        atlasConnected = false;
      }
      const storageEngine = atlasConnected ? 'mongodb_atlas' : 'local_json_fallback';
      const dataSource = atlasConnected ? 'portal_builder_companies' : 'local_json:builder_companies';

      // Single record detail lookup
      if (req.query?.id) {
        const targetId = String(req.query.id).trim();
        const found = safeRaw.find((b) => b && b.builder_id === targetId);
        if (!found) {
          return res.status(404).json({
            ok: false,
            error: 'RECORD_NOT_FOUND',
            message: 'Builder record not found.'
          });
        }
        return res.status(200).json({
          ok: true,
          module: 'BUILDERS_DATABASE',
          atlasConnected,
          storageEngine,
          dataSource,
          lastRefreshedAt: new Date().toISOString(),
          record: projectBuilderRecord(found)
        });
      }

      const sortBy = String(req.query?.sortBy || 'company_name').trim();
      const sortDir = String(req.query?.sortDir || 'asc').trim().toLowerCase();
      if (!BUILDER_SORT_ALLOWLIST.has(sortBy)) {
        return res.status(400).json({
          ok: false,
          error: 'INVALID_SORT_FIELD',
          message: `Unsupported sort field: ${sortBy}`
        });
      }
      if (sortDir !== 'asc' && sortDir !== 'desc') {
        return res.status(400).json({
          ok: false,
          error: 'INVALID_SORT_DIRECTION',
          message: 'sortDir must be asc or desc'
        });
      }

      const metrics = computeBuilderMetrics(safeRaw);
      let filtered = safeRaw.map(projectBuilderRecord);

      const search = String(req.query?.search || '').trim().toLowerCase();
      if (search) {
        filtered = filtered.filter((b) =>
          b.company_name.toLowerCase().includes(search) ||
          b.brand_name.toLowerCase().includes(search) ||
          b.builder_id.toLowerCase().includes(search) ||
          b.city.toLowerCase().includes(search) ||
          b.contact_person.toLowerCase().includes(search) ||
          b.maharera_registration.toLowerCase().includes(search)
        );
      }

      const verificationStatus = String(req.query?.verification_status || req.query?.status || '').trim();
      if (verificationStatus && verificationStatus !== 'ALL') {
        filtered = filtered.filter((b) => b.verification_status === verificationStatus);
      }

      const outreachReadiness = String(req.query?.outreach_readiness || '').trim();
      if (outreachReadiness && outreachReadiness !== 'ALL') {
        filtered = filtered.filter((b) => b.outreach_readiness === outreachReadiness);
      }

      const city = String(req.query?.city || '').trim().toLowerCase();
      if (city && city !== 'all') {
        filtered = filtered.filter((b) => b.city.toLowerCase() === city);
      }

      filtered.sort((a, b) => {
        const av = a[sortBy] ?? '';
        const bv = b[sortBy] ?? '';
        let cmp = 0;
        if (typeof av === 'number' && typeof bv === 'number') {
          cmp = av - bv;
        } else {
          cmp = String(av).localeCompare(String(bv), undefined, { sensitivity: 'base' });
        }
        return sortDir === 'desc' ? -cmp : cmp;
      });

      const totalFiltered = filtered.length;
      const { page, limit } = parsePagination(req.query?.page, req.query?.limit, 20, 100);
      const startIndex = (page - 1) * limit;
      const paginated = filtered.slice(startIndex, startIndex + limit);

      return res.status(200).json({
        ok: true,
        module: 'BUILDERS_DATABASE',
        atlasConnected,
        storageEngine,
        dataSource,
        durableStorageConfigured: Boolean(process.env.UPSTASH_REDIS_REST_URL),
        lastRefreshedAt: new Date().toISOString(),
        metrics,
        pagination: {
          page,
          limit,
          total: totalFiltered,
          totalPages: Math.max(1, Math.ceil(totalFiltered / limit))
        },
        records: paginated
      });
    }

    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE') {
      const perm = req.method === 'POST' ? PERMISSIONS.BUILDERS_CREATE : req.method === 'PUT' ? PERMISSIONS.BUILDERS_UPDATE : PERMISSIONS.BUILDERS_DELETE;
      const session = await requirePortalPermission(authStore, perm, { requireCsrf: true })(req, res);
      if (!session) return;

      if (req.method === 'POST') {
        const v = validateBuilderEnquiry(req.body);
        if (!v.valid) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', errors: v.errors });
      }

      if (!process.env.UPSTASH_REDIS_REST_URL) {
        return res.status(503).json({
          ok: false,
          error: 'DURABLE_STORAGE_UNAVAILABLE',
          message: 'Mutation blocked: no approved durable storage backend is configured.'
        });
      }

      return res.status(201).json({ ok: true, module: 'BUILDERS_DATABASE' });
    }

    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  };
}

export default createBuildersPortalHandler();
