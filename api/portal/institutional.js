import { createRequire } from 'module';
import { defaultPortalAuth, requirePortalPermission, PERMISSIONS } from '../../src/lib/portalAuth.js';
import { validateInstitutionalEnquiry } from '../../src/lib/buildersInstitutional.js';

const require = createRequire(import.meta.url);

let _portalDb = null;
function getPortalDb() {
  if (!_portalDb) {
    _portalDb = require('../../src/models/portalDatabase.cjs');
  }
  return _portalDb;
}

let _categoryHelper = null;
function getCategoryHelper() {
  if (!_categoryHelper) {
    _categoryHelper = require('../../src/utils/educationCategoryHelper.cjs');
  }
  return _categoryHelper;
}

const INSTITUTIONAL_SORT_ALLOWLIST = new Set([
  'institution_id',
  'institution_name',
  'institution_type',
  'institution_category',
  'city',
  'state',
  'verification_status',
  'lead_priority_tier',
  'qualification_score',
  'created_at',
  'updated_at'
]);

function parsePagination(pageRaw, limitRaw, defaultLimit = 20, maxLimit = 100) {
  const parsedPage = Number.parseInt(String(pageRaw ?? '1'), 10);
  const parsedLimit = Number.parseInt(String(limitRaw ?? defaultLimit), 10);
  const page = Number.isInteger(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
  const limit = Number.isInteger(parsedLimit) && parsedLimit >= 1 ? Math.min(parsedLimit, maxLimit) : defaultLimit;
  return { page, limit };
}

function formatLeadershipContact(lg) {
  if (!lg) return '';
  if (typeof lg === 'string') return lg.trim();
  if (typeof lg === 'object') {
    const name = String(
      lg.primary_decision_maker_name ||
      lg.managing_trustee_name ||
      lg.chairman_name ||
      lg.director_name ||
      lg.secretary_name ||
      lg.owner_founder_name ||
      ''
    ).trim();
    const title = String(lg.primary_decision_maker_designation || '').trim();
    if (name && title) return `${name} (${title})`;
    return name || title || '';
  }
  return String(lg);
}

function projectInstitutionRecord(inst, helper) {
  const schoolMatch = helper.isSchool(inst);
  const collegeMatch = helper.isCollege(inst);
  const institutionType = schoolMatch ? 'School' : (collegeMatch ? 'College' : (inst.institution_category || 'Institution'));
  const vStatus = String(inst.verification_status || 'Unverified_Pending').trim();

  return {
    institution_id: inst.institution_id || '',
    institution_name: inst.institution_name || '',
    institution_type: institutionType,
    institution_category: inst.institution_category || '',
    subcategory: inst.subcategory || '',
    board_affiliation: inst.board_affiliation || '',
    parent_trust_society: inst.parent_trust_society || '',
    city: inst.city || '',
    district: inst.district || '',
    state: inst.state || '',
    contact_person: formatLeadershipContact(inst.leadership_governance),
    official_email: inst.official_email || '',
    official_telephone: inst.official_telephone || '',
    institution_website: inst.institution_website || inst.website || '',
    lead_priority_tier: inst.lead_priority_tier || '',
    qualification_score: Number.isFinite(Number(inst.qualification_score)) ? Number(inst.qualification_score) : null,
    verification_status: vStatus,
    record_status: vStatus === 'Disqualified' ? 'Inactive' : (vStatus === 'Verified' ? 'Active' : 'Pending'),
    created_at: inst.created_at || null,
    updated_at: inst.updated_at || inst.reconciled_at || null
  };
}

function computeInstitutionalMetrics(records, helper) {
  const seen = new Set();
  const unique = [];
  for (const r of records) {
    if (r && r.institution_id && !seen.has(r.institution_id)) {
      seen.add(r.institution_id);
      unique.push(r);
    }
  }

  const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
  let totalSchools = 0;
  let totalColleges = 0;
  let activeInstitutions = 0;
  let pendingVerification = 0;
  let inactiveInstitutions = 0;
  let aPlusPriority = 0;
  let aPriority = 0;
  let recentlyAdded = 0;

  for (const inst of unique) {
    if (helper.isSchool(inst)) totalSchools += 1;
    else if (helper.isCollege(inst)) totalColleges += 1;

    const vStatus = String(inst.verification_status || '').trim();
    if (vStatus === 'Verified') activeInstitutions += 1;
    else if (vStatus === 'Disqualified') inactiveInstitutions += 1;
    else pendingVerification += 1;

    if (inst.lead_priority_tier === 'A+') aPlusPriority += 1;
    else if (inst.lead_priority_tier === 'A') aPriority += 1;

    if (inst.created_at) {
      const ts = Date.parse(inst.created_at);
      if (!Number.isNaN(ts) && ts >= thirtyDaysAgo) recentlyAdded += 1;
    }
  }

  return {
    totalInstitutions: unique.length,
    totalSchools,
    totalColleges,
    activeInstitutions,
    pendingVerification,
    inactiveInstitutions,
    aPlusPriority,
    aPriority,
    recentlyAdded
  };
}

export function createInstitutionalPortalHandler(authStore = defaultPortalAuth, options = {}) {
  const getDb = options.getDb || getPortalDb;

  return async function handler(req, res) {
    if (req.method === 'GET') {
      const action = req.query?.action || 'list';
      const perm = action === 'export' ? PERMISSIONS.INSTITUTIONAL_EXPORT : PERMISSIONS.INSTITUTIONAL_READ;
      const session = await requirePortalPermission(authStore, perm, { requireCsrf: false })(req, res);
      if (!session) return;

      let rawRecords;
      try {
        const db = getDb();
        if (!db || typeof db.getAll !== 'function') {
          throw new Error('Portal database unavailable');
        }
        rawRecords = db.getAll('education_institutions');
      } catch {
        return res.status(503).json({
          ok: false,
          error: 'DATABASE_UNAVAILABLE',
          message: 'Unable to query Institutional database at this time.'
        });
      }

      const helper = getCategoryHelper();
      const safeRaw = Array.isArray(rawRecords) ? rawRecords : [];
      let atlasConnected = false;
      try {
        const db = getDb();
        atlasConnected = Boolean(db && db.isMongoConnected);
      } catch {
        atlasConnected = false;
      }
      const storageEngine = atlasConnected ? 'mongodb_atlas' : 'local_json_fallback';
      const dataSource = atlasConnected ? 'portal_education_institutions' : 'local_json:education_institutions';

      // Single record detail lookup
      if (req.query?.id) {
        const targetId = String(req.query.id).trim();
        const found = safeRaw.find((i) => i && i.institution_id === targetId);
        if (!found) {
          return res.status(404).json({
            ok: false,
            error: 'RECORD_NOT_FOUND',
            message: 'Institution record not found.'
          });
        }
        return res.status(200).json({
          ok: true,
          module: 'INSTITUTIONAL_DATABASE',
          atlasConnected,
          storageEngine,
          dataSource,
          lastRefreshedAt: new Date().toISOString(),
          record: projectInstitutionRecord(found, helper)
        });
      }

      const sortBy = String(req.query?.sortBy || 'institution_name').trim();
      const sortDir = String(req.query?.sortDir || 'asc').trim().toLowerCase();
      if (!INSTITUTIONAL_SORT_ALLOWLIST.has(sortBy)) {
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

      const metrics = computeInstitutionalMetrics(safeRaw, helper);
      let filtered = safeRaw.map((inst) => projectInstitutionRecord(inst, helper));

      const search = String(req.query?.search || '').trim().toLowerCase();
      if (search) {
        filtered = filtered.filter((i) =>
          i.institution_name.toLowerCase().includes(search) ||
          i.institution_id.toLowerCase().includes(search) ||
          i.city.toLowerCase().includes(search) ||
          i.state.toLowerCase().includes(search) ||
          i.parent_trust_society.toLowerCase().includes(search) ||
          i.board_affiliation.toLowerCase().includes(search)
        );
      }

      const typeFilter = String(req.query?.type || req.query?.category || '').trim().toLowerCase();
      if (typeFilter && typeFilter !== 'all') {
        if (typeFilter === 'school' || typeFilter === 'schools') {
          filtered = filtered.filter((i) => i.institution_type === 'School');
        } else if (typeFilter === 'college' || typeFilter === 'colleges') {
          filtered = filtered.filter((i) => i.institution_type === 'College');
        } else {
          filtered = filtered.filter((i) => i.institution_category.toLowerCase() === typeFilter);
        }
      }

      const verificationStatus = String(req.query?.verification_status || req.query?.status || '').trim();
      if (verificationStatus && verificationStatus !== 'ALL') {
        filtered = filtered.filter((i) => i.verification_status === verificationStatus);
      }

      const tier = String(req.query?.tier || '').trim();
      if (tier && tier !== 'ALL') {
        filtered = filtered.filter((i) => i.lead_priority_tier === tier);
      }

      const state = String(req.query?.state || '').trim().toLowerCase();
      if (state && state !== 'all') {
        filtered = filtered.filter((i) => i.state.toLowerCase() === state);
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
        module: 'INSTITUTIONAL_DATABASE',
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
      const perm = req.method === 'POST' ? PERMISSIONS.INSTITUTIONAL_CREATE : req.method === 'PUT' ? PERMISSIONS.INSTITUTIONAL_UPDATE : PERMISSIONS.INSTITUTIONAL_DELETE;
      const session = await requirePortalPermission(authStore, perm, { requireCsrf: true })(req, res);
      if (!session) return;

      if (req.method === 'POST') {
        const v = validateInstitutionalEnquiry(req.body);
        if (!v.valid) return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', errors: v.errors });
      }

      if (!process.env.UPSTASH_REDIS_REST_URL) {
        return res.status(503).json({
          ok: false,
          error: 'DURABLE_STORAGE_UNAVAILABLE',
          message: 'Mutation blocked: no approved durable storage backend is configured.'
        });
      }

      return res.status(201).json({ ok: true, module: 'INSTITUTIONAL_DATABASE' });
    }

    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  };
}

export default createInstitutionalPortalHandler();
