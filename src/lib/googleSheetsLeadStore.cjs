// src/lib/googleSheetsLeadStore.cjs
// ─────────────────────────────────────────────────────────────────────────────
// AVANI LOAN SERVICES — GOOGLE SHEETS-ONLY LEAD COLLECTION STORE (PHASE 3B)
//
// Single system of record for ALL new website leads & enquiries.
// Strictly NO MongoDB Atlas, NO local JSON files, NO fallback databases,
// NO third-party CRM forwarding, NO credentials on disk or in frontend code.
// ─────────────────────────────────────────────────────────────────────────────

'use strict';

const crypto = require('crypto');

const SHEET_COLUMNS = Object.freeze([
  'lead_id',
  'timestamp_iso',
  'idempotency_key_hash',
  'category',
  'full_name',
  'mobile',
  'email',
  'city',
  'state',
  'organization_name',
  'designation',
  'institution_category',
  'loan_type',
  'requested_amount',
  'employment_type',
  'monthly_income',
  'consent_status',
  'consent_timestamp',
  'lead_source',
  'campaign',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'notes',
  'status'
]);

const FIELD_LIMITS = Object.freeze({
  name: 120,
  email: 254,
  city: 80,
  state: 80,
  loanType: 80,
  amount: 40,
  employmentType: 60,
  monthlyIncome: 60,
  organizationName: 150,
  designation: 80,
  institutionCategory: 80,
  source: 80,
  campaign: 80,
  utm: 80,
  notes: 500,
  idempotencyKey: 128
});

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const FORMULA_PREFIX_REGEX = /^[\s]*[=+\-@\t\r]/;
const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9._:-]{8,128}$/;
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_DEDUP_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_DEDUP_ENTRIES = 10000;

/**
 * Neutralize spreadsheet formula injection by prefixing risky leading characters
 * with a single quote. Sheets displays the literal text without evaluating formulas.
 */
function sanitizeSheetCell(value, maxLen = 500) {
  if (value === null || value === undefined) return '';
  let str = String(value).trim();
  if (str.length > maxLen) {
    str = str.slice(0, maxLen);
  }
  if (FORMULA_PREFIX_REGEX.test(str)) {
    return `'${str}`;
  }
  return str;
}

function normalizeIndianMobile(phone) {
  if (typeof phone !== 'string' && typeof phone !== 'number') return null;
  const digits = String(phone).replace(/\D/g, '');
  const raw10 = digits.length > 10 ? digits.slice(-10) : digits;
  if (!/^[6-9]\d{9}$/.test(raw10)) return null;
  return raw10;
}

function hashIdempotencyKey(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 32);
}

function parsePositiveRowNumber(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseRowFromUpdatedRange(updatedRange) {
  if (typeof updatedRange !== 'string') return null;
  const match = updatedRange.match(/![A-Z]+(\d+)(?::[A-Z]+\d+)?$/i);
  if (!match) return null;
  return parsePositiveRowNumber(match[1]);
}

function classifySheetsError(err) {
  const status = err && (err.status || err.statusCode || (err.response && err.response.status));
  const code = String((err && err.code) || '').toUpperCase();
  const msg = String((err && err.message) || '').toLowerCase();

  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || msg.includes('timeout') || msg.includes('timed out')) {
    return { code: 'GOOGLE_SHEETS_TIMEOUT', message: 'Google Sheets request timed out. Please try again later.' };
  }
  if (status === 401 || status === 403 || code === 'INVALID_CREDENTIALS' || msg.includes('unauthorized') || msg.includes('invalid_grant') || msg.includes('permission')) {
    return { code: 'GOOGLE_SHEETS_AUTH_FAILED', message: 'Google Sheets authorization failed. Submission was not recorded.' };
  }
  return { code: 'GOOGLE_SHEETS_UNAVAILABLE', message: 'Google Sheets service is temporarily unavailable. Submission was not recorded.' };
}

function validateAndNormalizeLead(raw = {}, options = {}) {
  const errors = [];
  if (!raw || typeof raw !== 'object') {
    return { valid: false, errors: ['Invalid request payload.'] };
  }

  const checkLen = (val, field, limit) => {
    if (val !== undefined && val !== null && String(val).length > limit) {
      errors.push(`${field} exceeds maximum length of ${limit} characters.`);
    }
  };

  const name = String(raw.name || raw.fullName || raw.contact_person || raw.contactPerson || '').trim();
  const rawPhone = raw.phone ?? raw.mobile ?? raw.business_telephone ?? raw.telephone ?? raw.whatsapp ?? '';
  const email = String(raw.email || raw.official_email || raw.officialEmail || '').trim().toLowerCase();
  const city = String(raw.city || '').trim();
  const state = String(raw.state || '').trim();
  const loanType = String(raw.loanType || raw.loanProduct || raw.product || raw.fundingPurpose || raw.funding_requirement || 'Personal Loan').trim();
  const amount = String(raw.amount ?? raw.requestedAmount ?? raw.estimatedFundingRequirement ?? raw.estimated_amount ?? raw.fundingRequirement ?? '').trim();
  const employmentType = String(raw.employmentType || raw.customerProfile || '').trim();
  const monthlyIncome = String(raw.monthlyIncome || raw.monthlyIncomeRange || '').trim();
  const organizationName = String(raw.organizationName || raw.company_name || raw.institution_name || raw.builderName || raw.institutionName || '').trim();
  const designation = String(raw.designation || '').trim();
  const institutionCategory = String(raw.institutionCategory || raw.institution_category || '').trim();
  const source = String(raw.source || raw.leadSource || 'WEBSITE').trim();
  const campaign = String(raw.campaign || raw.utm_campaign || '').trim();
  const utmSource = String(raw.utmSource || raw.utm_source || '').trim();
  const utmMedium = String(raw.utmMedium || raw.utm_medium || '').trim();
  const utmCampaign = String(raw.utmCampaign || raw.utm_campaign || '').trim();
  const utmContent = String(raw.utmContent || raw.utm_content || '').trim();
  const utmTerm = String(raw.utmTerm || raw.utm_term || '').trim();
  const notes = String(raw.notes || raw.enquiry_description || '').trim();
  const category = String(options.category || raw.category || 'RETAIL_LOAN').trim().toUpperCase();

  // Check raw lengths BEFORE truncation to reject oversized/abusive payloads
  checkLen(name, 'name', FIELD_LIMITS.name);
  checkLen(email, 'email', FIELD_LIMITS.email);
  checkLen(city, 'city', FIELD_LIMITS.city);
  checkLen(state, 'state', FIELD_LIMITS.state);
  checkLen(loanType, 'loanType', FIELD_LIMITS.loanType);
  checkLen(amount, 'amount', FIELD_LIMITS.amount);
  checkLen(employmentType, 'employmentType', FIELD_LIMITS.employmentType);
  checkLen(monthlyIncome, 'monthlyIncome', FIELD_LIMITS.monthlyIncome);
  checkLen(organizationName, 'organizationName', FIELD_LIMITS.organizationName);
  checkLen(designation, 'designation', FIELD_LIMITS.designation);
  checkLen(institutionCategory, 'institutionCategory', FIELD_LIMITS.institutionCategory);
  checkLen(source, 'source', FIELD_LIMITS.source);
  checkLen(campaign, 'campaign', FIELD_LIMITS.campaign);
  checkLen(utmSource, 'utmSource', FIELD_LIMITS.utm);
  checkLen(utmMedium, 'utmMedium', FIELD_LIMITS.utm);
  checkLen(utmCampaign, 'utmCampaign', FIELD_LIMITS.utm);
  checkLen(utmContent, 'utmContent', FIELD_LIMITS.utm);
  checkLen(utmTerm, 'utmTerm', FIELD_LIMITS.utm);
  checkLen(notes, 'notes', FIELD_LIMITS.notes);

  if (name.length < 2) {
    errors.push('Valid contact name is required.');
  }

  const mobile = normalizeIndianMobile(rawPhone);
  if (!mobile) {
    errors.push('Valid 10-digit Indian mobile number is required.');
  }

  if (email && !EMAIL_REGEX.test(email)) {
    errors.push('Invalid email address format.');
  }

  if (options.requireOrganization && organizationName.length < 2) {
    errors.push('Organization/institution name is required.');
  }

  // Reject explicit formula injection attempts at validation layer if strict mode enabled
  const formulaFields = [
    ['name', name],
    ['email', email],
    ['city', city],
    ['state', state],
    ['organizationName', organizationName],
    ['designation', designation],
    ['loanType', loanType],
    ['notes', notes]
  ];
  for (const [field, val] of formulaFields) {
    if (val && FORMULA_PREFIX_REGEX.test(val)) {
      if (options.rejectFormulaInjection) {
        errors.push(`Invalid leading character in field: ${field}.`);
      }
    }
  }

  const consentStatusRaw = String(raw.consentStatus || '').trim().toUpperCase();
  const consentGranted =
    raw.consent === true ||
    raw.consentGiven === true ||
    raw.privacy_acknowledgement === true ||
    consentStatusRaw === 'GRANTED';
  const consentDenied =
    raw.consent === false ||
    raw.consentGiven === false ||
    raw.privacy_acknowledgement === false ||
    consentStatusRaw === 'DENIED' ||
    consentStatusRaw === 'REVOKED' ||
    consentStatusRaw === 'OPTED_OUT';

  if (consentDenied || !consentGranted) {
    return {
      valid: false,
      consentDenied: true,
      errors: ['Explicit affirmative DPDP Act consent is required.']
    };
  }

  const suppliedKey = String(raw.idempotencyKey || raw.clientSubmissionId || raw.enquiryKey || '').trim();
  if (suppliedKey && !IDEMPOTENCY_KEY_REGEX.test(suppliedKey)) {
    errors.push('Malformed idempotency key.');
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const nowIso = new Date().toISOString();
  const datePart = nowIso.slice(0, 10).replace(/-/g, '');
  const leadId = String(raw.leadId || raw.enquiry_id || `ALS-${datePart}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`);
  const idempotencyKey = suppliedKey || `IDEMP-${crypto.randomUUID()}`;
  const idempotencyKeyHash = hashIdempotencyKey(idempotencyKey);

  const payloadHash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ name: name.toLowerCase(), mobile, email, loanType: loanType.toLowerCase(), amount, organizationName: organizationName.toLowerCase(), category }))
    .digest('hex')
    .slice(0, 32);

  // Neutralize every string cell prior to writing to Google Sheets
  const rowValues = [
    sanitizeSheetCell(leadId, 64),
    nowIso,
    idempotencyKeyHash,
    sanitizeSheetCell(category, 40),
    sanitizeSheetCell(name, FIELD_LIMITS.name),
    sanitizeSheetCell(mobile, 16), // 10-digit numeric string, never formula-interpreted
    sanitizeSheetCell(email, FIELD_LIMITS.email),
    sanitizeSheetCell(city || '', FIELD_LIMITS.city),
    sanitizeSheetCell(state || '', FIELD_LIMITS.state),
    sanitizeSheetCell(organizationName, FIELD_LIMITS.organizationName),
    sanitizeSheetCell(designation, FIELD_LIMITS.designation),
    sanitizeSheetCell(institutionCategory, FIELD_LIMITS.institutionCategory),
    sanitizeSheetCell(loanType, FIELD_LIMITS.loanType),
    sanitizeSheetCell(amount, FIELD_LIMITS.amount),
    sanitizeSheetCell(employmentType, FIELD_LIMITS.employmentType),
    sanitizeSheetCell(monthlyIncome, FIELD_LIMITS.monthlyIncome),
    'GRANTED',
    raw.consentTimestamp ? String(raw.consentTimestamp) : nowIso,
    sanitizeSheetCell(source, FIELD_LIMITS.source),
    sanitizeSheetCell(campaign, FIELD_LIMITS.campaign),
    sanitizeSheetCell(utmSource, FIELD_LIMITS.utm),
    sanitizeSheetCell(utmMedium, FIELD_LIMITS.utm),
    sanitizeSheetCell(utmCampaign, FIELD_LIMITS.utm),
    sanitizeSheetCell(utmContent, FIELD_LIMITS.utm),
    sanitizeSheetCell(utmTerm, FIELD_LIMITS.utm),
    sanitizeSheetCell(notes, FIELD_LIMITS.notes),
    'NEW'
  ];

  return {
    valid: true,
    lead: {
      leadId,
      idempotencyKey,
      idempotencyKeyHash,
      payloadHash,
      category,
      timestamp: nowIso,
      rowValues
    }
  };
}

function createMemoryDedupStore(ttlMs = DEFAULT_DEDUP_TTL_MS) {
  const entries = new Map();
  function prune(now) {
    if (entries.size <= MAX_DEDUP_ENTRIES) return;
    for (const [k, v] of entries.entries()) {
      if (now - v.ts > ttlMs) entries.delete(k);
    }
  }
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return null;
      if (Date.now() - entry.ts > ttlMs) {
        entries.delete(key);
        return null;
      }
      return entry;
    },
    set(key, value) {
      const now = Date.now();
      prune(now);
      entries.set(key, { ...value, ts: now });
    },
    delete(key) {
      entries.delete(key);
    },
    size() {
      return entries.size;
    }
  };
}

/**
 * Keyless WIF/OIDC or explicit in-memory credential auth provider abstraction.
 * Zero credentials ever written to disk. No hidden JSON-key fallback.
 */
function createSheetsAuthProvider(env = process.env) {
  const wifProvider = String(env.GOOGLE_WIF_PROVIDER || '').trim();
  const saEmail = String(env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const oidcToken = String(env.VERCEL_OIDC_TOKEN || '').trim();
  const rawCredentials = String(env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();

  if (wifProvider && saEmail) {
    return {
      mode: 'wif_oidc',
      configured: true,
      async getClient() {
        const { google } = require('googleapis');
        const client = google.auth.ExternalAccountClient.fromJSON({
          type: 'external_account',
          audience: wifProvider.startsWith('//') ? wifProvider : `//iam.googleapis.com/${wifProvider}`,
          subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
          token_url: 'https://sts.googleapis.com/v1/token',
          service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(saEmail)}:generateAccessToken`,
          subject_token_supplier: {
            getSubjectToken: async () => {
              if (env.VERCEL_OIDC_TOKEN) return String(env.VERCEL_OIDC_TOKEN).trim();
              try {
                const { getVercelOidcToken } = require('@vercel/oidc');
                const tok = await getVercelOidcToken();
                if (tok) return tok;
              } catch { /* fall through to fail-closed */ }
              const err = new Error('Vercel OIDC token unavailable in request context');
              err.code = 'VERCEL_OIDC_TOKEN_MISSING';
              throw err;
            }
          }
        });
        client.scopes = ['https://www.googleapis.com/auth/spreadsheets'];
        return client;
      }
    };
  }

  if (rawCredentials) {
    return {
      mode: 'service_account_json',
      configured: true,
      async getClient() {
        let credentials;
        try {
          credentials = JSON.parse(rawCredentials);
        } catch {
          const err = new Error('Invalid service account credential format');
          err.code = 'INVALID_CREDENTIALS';
          throw err;
        }
        const { google } = require('googleapis');
        const auth = new google.auth.GoogleAuth({
          credentials,
          scopes: ['https://www.googleapis.com/auth/spreadsheets']
        });
        return auth.getClient();
      }
    };
  }

  return null;
}

/**
 * Default Google Sheets API v4 append adapter (server-side only, in-memory credentials).
 * Zero credentials ever written to disk. Zero hardcoded spreadsheet IDs.
 */
function createDefaultSheetsClient(env = process.env) {
  const spreadsheetId = String(env.GOOGLE_SHEETS_ID || env.GOOGLE_SHEET_ID || '').trim();
  const sheetRange = String(env.GOOGLE_SHEETS_LEADS_RANGE || 'Leads!A:AA').trim();
  const authProvider = createSheetsAuthProvider(env);

  if (!spreadsheetId || !authProvider || !authProvider.configured) {
    return null;
  }

  return {
    configured: true,
    authMode: authProvider.mode,
    async appendRow(rowValues, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
      const { google } = require('googleapis');
      const client = await authProvider.getClient();
      const sheets = google.sheets({ version: 'v4', auth: client });

      let timer;
      try {
        const resp = await Promise.race([
          sheets.spreadsheets.values.append({
            spreadsheetId,
            range: sheetRange,
            valueInputOption: 'RAW',
            insertDataOption: 'INSERT_ROWS',
            requestBody: { values: [rowValues] }
          }),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              const e = new Error('Google Sheets append timeout');
              e.code = 'ETIMEDOUT';
              reject(e);
            }, timeoutMs);
            if (timer.unref) timer.unref();
          })
        ]);

        const updatedRange = resp && resp.data && resp.data.updates && resp.data.updates.updatedRange;
        const rowNumber = parseRowFromUpdatedRange(updatedRange);
        return {
          ok: Boolean(rowNumber),
          rowNumber
        };
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  };
}

function createGoogleSheetsLeadStore(options = {}) {
  const dedupStore = options.dedupStore || createMemoryDedupStore(options.dedupTtlMs);
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const getClient = options.getClient || (() => createDefaultSheetsClient(options.env || process.env));
  const logger = options.logger || (() => {});

  return {
    SHEET_COLUMNS,
    validateAndNormalizeLead,

    /**
     * Persist a validated website lead STRICTLY to Google Sheets.
     * NEVER falls back to MongoDB, local JSON, or any third-party CRM.
     */
    async appendLead(rawPayload, meta = {}) {
      const validation = validateAndNormalizeLead(rawPayload, meta);
      if (!validation.valid) {
        return {
          ok: false,
          persisted: false,
          status: validation.consentDenied ? 403 : 400,
          error: validation.consentDenied ? 'CONSENT_REQUIRED' : 'VALIDATION_FAILED',
          errors: validation.errors
        };
      }

      const { lead } = validation;
      const existing = dedupStore.get(lead.idempotencyKeyHash);
      if (existing) {
        if (existing.payloadHash !== lead.payloadHash) {
          return {
            ok: false,
            persisted: false,
            status: 409,
            error: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
            message: 'Idempotency key cannot be reused with a different enquiry payload.'
          };
        }
        return {
          ok: true,
          persisted: true,
          duplicate: true,
          status: 200,
          leadId: existing.leadId,
          rowNumber: existing.rowNumber,
          destination: 'GOOGLE_SHEETS',
          message: 'Duplicate submission safely absorbed.'
        };
      }

      let client;
      try {
        client = getClient();
      } catch {
        client = null;
      }

      if (!client || client.configured === false || typeof client.appendRow !== 'function') {
        logger({ event: 'SHEETS_NOT_CONFIGURED', leadId: lead.leadId, category: lead.category });
        return {
          ok: false,
          persisted: false,
          status: 503,
          error: 'GOOGLE_SHEETS_NOT_CONFIGURED',
          message: 'Online enquiry storage is not configured right now. Please contact our advisory desk directly.'
        };
      }

      try {
        const result = await client.appendRow(lead.rowValues, {
          timeoutMs,
          leadId: lead.leadId,
          idempotencyKeyHash: lead.idempotencyKeyHash,
          category: lead.category
        });

        const rowNumber = parsePositiveRowNumber(result && result.rowNumber);
        if (!result || !result.ok || !rowNumber) {
          logger({ event: 'SHEETS_WRITE_UNCONFIRMED', leadId: lead.leadId, category: lead.category });
          return {
            ok: false,
            persisted: false,
            status: 503,
            error: 'GOOGLE_SHEETS_UNAVAILABLE',
            message: 'Google Sheets did not confirm persistence of this enquiry. Please try again later.'
          };
        }

        dedupStore.set(lead.idempotencyKeyHash, {
          leadId: lead.leadId,
          payloadHash: lead.payloadHash,
          rowNumber
        });

        // Safe metadata log — zero PII (no name, phone, email, or amount)
        logger({
          event: 'SHEETS_LEAD_PERSISTED',
          leadId: lead.leadId,
          category: lead.category,
          idempotencyKeyHash: lead.idempotencyKeyHash,
          rowNumber
        });

        return {
          ok: true,
          persisted: true,
          duplicate: false,
          status: 201,
          leadId: lead.leadId,
          rowNumber,
          destination: 'GOOGLE_SHEETS',
          message: 'Your enquiry has been recorded.'
        };
      } catch (err) {
        const classified = classifySheetsError(err);
        logger({
          event: classified.code,
          leadId: lead.leadId,
          category: lead.category
        });
        return {
          ok: false,
          persisted: false,
          status: 503,
          error: classified.code,
          message: classified.message
        };
      }
    }
  };
}

const defaultGoogleSheetsLeadStore = createGoogleSheetsLeadStore();

module.exports = {
  SHEET_COLUMNS,
  FIELD_LIMITS,
  sanitizeSheetCell,
  normalizeIndianMobile,
  hashIdempotencyKey,
  parseRowFromUpdatedRange,
  validateAndNormalizeLead,
  createMemoryDedupStore,
  createGoogleSheetsLeadStore,
  defaultGoogleSheetsLeadStore
};
