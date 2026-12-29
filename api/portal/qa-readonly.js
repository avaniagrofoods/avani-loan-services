import fs from 'fs';
import path from 'path';

export function isQaReadonlyAllowed(req, env = process.env) {
  if (env.VERCEL_ENV !== 'preview') return { ok: false, reason: 'NOT_PREVIEW_ENV' };
  if (env.ALS_PREVIEW_READONLY_QA_ENABLED !== 'true') return { ok: false, reason: 'QA_DISABLED' };
  const expectedHost = String(env.VERCEL_URL || '').toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  if (!expectedHost || expectedHost === 'www.avanifinserv.com' || expectedHost === 'avanifinserv.com') {
    return { ok: false, reason: 'VERCEL_URL_INVALID' };
  }
  const expiresAt = Date.parse(String(env.ALS_PREVIEW_READONLY_QA_EXPIRES_AT || ''));
  if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) {
    return { ok: false, reason: 'QA_EXPIRED' };
  }
  const host = String(req?.headers?.host || '').toLowerCase().split(':')[0];
  if (host !== expectedHost) {
    return { ok: false, reason: 'HOST_NOT_ALLOWED' };
  }
  return { ok: true };
}

function projectBuilder(r) {
  return {
    name: r.company_name || r.builder_name || r.name || 'N/A',
    city: r.city || '',
    state: r.state || '',
    category: r.category || r.builder_tier || 'Builder',
    verification_status: r.verification_status || ''
  };
}

function projectInstitutional(r) {
  return {
    name: r.institution_name || r.name || 'N/A',
    city: r.city || '',
    state: r.state || '',
    institution_category: r.institution_category || 'Unknown',
    verification_status: r.verification_status || ''
  };
}

export default function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }
  const gate = isQaReadonlyAllowed(req);
  if (!gate.ok) {
    return res.status(403).json({ ok: false, error: gate.reason });
  }

  const type = String(req.query?.type || 'builders').toLowerCase();
  const q = String(req.query?.q || '').trim().toLowerCase();
  const category = String(req.query?.category || '').trim();
  const page = Math.max(1, parseInt(String(req.query?.page || '1'), 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(String(req.query?.limit || '20'), 10) || 20));

  const dataDir = path.join(process.cwd(), 'AVANI_LOAN_SERVICES_UNIFIED_PORTAL', 'data');
  const file = type === 'institutional' ? 'education_institutions.json' : 'builder_companies.json';
  const raw = JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8'));
  const arr = Array.isArray(raw) ? raw : (raw.records || []);

  const projected = arr.map(type === 'institutional' ? projectInstitutional : projectBuilder);
  const filtered = projected.filter((item) => {
    if (category && (item.institution_category || item.category) !== category) return false;
    if (!q) return true;
    return [item.name, item.city, item.state].some((v) => String(v || '').toLowerCase().includes(q));
  });

  const start = (page - 1) * limit;
  const items = filtered.slice(start, start + limit);

  return res.status(200).json({
    ok: true,
    banner: 'PREVIEW QA MODE — READ ONLY — NOT PRODUCTION',
    type,
    total: filtered.length,
    page,
    limit,
    items
  });
}
