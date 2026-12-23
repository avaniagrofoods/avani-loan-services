import crypto from 'node:crypto';
import { isLeadCaptureHoldActive, HOLD_CONTACT_INFO } from '../src/config/leadCaptureHold.js';
import { defaultGoogleSheetsLeadStore } from '../src/lib/googleSheetsLeadStore.js';
import { checkRateLimit } from '../src/lib/rateLimiter.js';
import {
  isValidIdempotencyKey,
  buildScopedKey,
  computePayloadHash,
  claimSubmission,
  completeSubmission,
  failSubmission,
  IDEMPOTENCY_OUTCOMES
} from '../src/lib/idempotency.js';
import {
  emitStructuredLog,
  dispatchOperationalAlert,
  LEAD_LIFECYCLE_STATES,
  EVENT_SEVERITY,
  EVENT_CATEGORIES,
  hashSubmissionData
} from '../src/lib/observability.js';

// ─────────────────────────────────────────────────────────────────
// AVANI LOAN SERVICES — SECURE WEBSITE LEAD INTAKE API (PHASE 9.6.1)
// Endpoint: POST /api/save-lead
// - Rate limiting via src/lib/rateLimiter.js (idempotency keys cannot bypass rate limit)
// - Endpoint+operation scoped idempotency via src/lib/idempotency.js
// - Canonical 8-stage lifecycle via src/lib/observability.js
// - Physical persistence confirmation requires verified positive row index
// ─────────────────────────────────────────────────────────────────

export function isValidOptionalEmail(email) {
  if (!email) return true;
  if (email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

export function isStagingCanaryPermitted(req) {
  if (!req) return false;
  const appEnv = String(process.env.APP_ENV || '').trim().toLowerCase();
  const vercelEnv = String(process.env.VERCEL_ENV || '').trim().toLowerCase();
  const nodeEnv = String(process.env.NODE_ENV || '').trim().toLowerCase();

  if (appEnv === 'production' || vercelEnv === 'production') return false;
  if (nodeEnv === 'production' && appEnv !== 'staging' && appEnv !== 'test') return false;

  const stagingCanaryEnabled = String(process.env.STAGING_CANARY_ENABLED || '').trim().toLowerCase() === 'true';
  const isStagingEnv = appEnv === 'staging' || appEnv === 'test';
  if (!stagingCanaryEnabled || !isStagingEnv) return false;

  const url = String(req.url || '');
  if (url.includes('bypass') || url.includes('override')) return false;
  const headers = req.headers || {};
  if (headers['x-bypass-hold'] || headers['x-force-bypass']) return false;

  const hostHeader = headers.host || req.hostname || '';
  const host = hostHeader.split(':')[0].toLowerCase();
  const authorizedHost = String(process.env.AUTHORIZED_STAGING_HOST || '').toLowerCase();
  const isAllowedHost = host === 'localhost' || host === '127.0.0.1' || host === '::1' || (authorizedHost && host === authorizedHost);
  if (!isAllowedHost) return false;

  const raw = req.body || {};
  return raw.synthetic === true || raw.isSyntheticCanary === true || headers['x-synthetic-canary'] === 'true';
}

export function normalizeIndianPhone(phone) {
  if (!phone) return null;
  const digits = String(phone).replace(/[^0-9]/g, '');
  const raw10 = digits.length > 10 ? digits.slice(-10) : digits;
  if (raw10.length !== 10 || !/^[6-9]/.test(raw10)) return null;
  return { formatted: `+91${raw10}`, raw10 };
}

function normalizeLoanCategory(loanType) {
  const norm = String(loanType || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (norm.includes('DOCTOR') || norm.includes('MEDIC')) return 'DOCTOR_LOAN';
  if (norm.includes('BUSIN') || norm.includes('COMMERC') || norm.includes('MSME')) return 'BUSINESS_LOAN';
  if (norm.includes('MORTG') || norm.includes('LAP') || norm.includes('AGAINSTPROP')) return 'MORTGAGE_LOAN';
  if (norm.includes('HOME') || norm.includes('HOUS')) return 'HOME_LOAN';
  if (norm.includes('GLOBAL') || norm.includes('ABROAD') || norm.includes('OVERSEA')) return 'EDUCATION_LOAN_GLOBAL';
  if (norm.includes('EDU') || norm.includes('STUD')) return 'EDUCATION_LOAN_INDIA';
  if (norm.includes('SCHOOL') || norm.includes('COLLEGE') || norm.includes('INSTITUT')) return 'SCHOOL_COLLEGE_FUNDING';
  return 'PERSONAL_LOAN';
}

function parseVerifiedRowNumber(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export default async function handler(req, res) {
  const startTime = Date.now();
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  const correlationId = req.headers?.['x-correlation-id'] || `CORR-WEB-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
  res.setHeader('X-Correlation-Id', correlationId);

  // ── LIFECYCLE STATE 1: RECEIVED ──
  emitStructuredLog({
    correlationId,
    state: LEAD_LIFECYCLE_STATES.RECEIVED,
    category: EVENT_CATEGORIES.LEAD_INGESTION,
    severity: EVENT_SEVERITY.INFO,
    message: 'Lead submission request received at endpoint boundary'
  });

  try {
    const raw = req.body || {};

    // ── RATE LIMITING (idempotency keys NEVER exempt requests here) ──
    const rateLimit = await checkRateLimit(req);

    if (!rateLimit.allowed) {
      const retryAfter = rateLimit.retryAfter || 60;
      res.setHeader('Retry-After', String(retryAfter));

      emitStructuredLog({
        correlationId,
        state: LEAD_LIFECYCLE_STATES.VALIDATION_REJECTED,
        category: EVENT_CATEGORIES.RATE_LIMIT,
        severity: EVENT_SEVERITY.WARN,
        message: `Rate limit exceeded: ${rateLimit.reason || 'THROTTLED'}`,
        metadata: { store: rateLimit.store, retryAfter, clientIpHash: rateLimit.clientIpHash }
      });

      if (rateLimit.store === 'FAIL_CLOSED_PROTECTION' || rateLimit.current > (rateLimit.limit * 2)) {
        dispatchOperationalAlert({
          correlationId,
          state: LEAD_LIFECYCLE_STATES.VALIDATION_REJECTED,
          category: EVENT_CATEGORIES.RATE_LIMIT,
          severity: EVENT_SEVERITY.CRITICAL,
          message: `Excessive or fail-closed rate limit event for client hash ${rateLimit.clientIpHash}`
        }).catch(() => {});
      }

      return res.status(429).json({
        success: false,
        correlationId,
        error: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many requests. Please slow down and try again.',
        retryAfter
      });
    }

    const name = (raw.name || raw.fullName || '').trim();
    const rawPhone = raw.phone || raw.mobile || raw.whatsapp || '';
    const rawLoanType = raw.loanType || raw.loanProduct || raw.product || 'Personal Loan';
    const email = (raw.email || '').trim();
    const city = (raw.city || 'Latur').trim();
    const state = (raw.state || 'Maharashtra').trim();

    if (!name || !rawPhone) {
      emitStructuredLog({
        correlationId,
        state: LEAD_LIFECYCLE_STATES.VALIDATION_REJECTED,
        category: EVENT_CATEGORIES.LEAD_INGESTION,
        severity: EVENT_SEVERITY.WARN,
        message: 'Validation rejected: Missing name or phone number'
      });
      return res.status(400).json({ success: false, correlationId, error: 'Name and valid phone number are required.' });
    }

    const phoneData = normalizeIndianPhone(rawPhone);
    if (!phoneData) {
      emitStructuredLog({
        correlationId,
        state: LEAD_LIFECYCLE_STATES.VALIDATION_REJECTED,
        category: EVENT_CATEGORIES.LEAD_INGESTION,
        severity: EVENT_SEVERITY.WARN,
        message: 'Validation rejected: Invalid Indian phone number format'
      });
      return res.status(400).json({ success: false, correlationId, error: 'Invalid mobile number. Please provide a valid 10-digit Indian mobile number.' });
    }

    if (!isValidOptionalEmail(email)) {
      emitStructuredLog({
        correlationId,
        state: LEAD_LIFECYCLE_STATES.VALIDATION_REJECTED,
        category: EVENT_CATEGORIES.LEAD_INGESTION,
        severity: EVENT_SEVERITY.WARN,
        message: 'Validation rejected: Invalid email format'
      });
      return res.status(400).json({ success: false, correlationId, error: 'Invalid email address format.' });
    }

    const normalizedConsentStatus = String(raw.consentStatus || '').trim().toUpperCase();
    const consentExplicitlyDenied =
      raw.consent === false ||
      normalizedConsentStatus === 'DENIED' ||
      normalizedConsentStatus === 'REVOKED' ||
      normalizedConsentStatus === 'OPTED_OUT';
    const consentExplicitlyGranted = raw.consent === true || normalizedConsentStatus === 'GRANTED';
    if (consentExplicitlyDenied || !consentExplicitlyGranted) {
      emitStructuredLog({
        correlationId,
        state: LEAD_LIFECYCLE_STATES.VALIDATION_REJECTED,
        category: EVENT_CATEGORIES.SECURITY,
        severity: EVENT_SEVERITY.WARN,
        message: 'Validation rejected: Explicit DPDP Act affirmative consent missing or revoked'
      });
      return res.status(403).json({ success: false, correlationId, error: 'DPDP Act Consent required: explicit affirmative applicant consent is required before processing.' });
    }

    // Validate client-supplied idempotency key if present; reject malformed keys
    const suppliedKey = String(raw.idempotencyKey || raw.enquiryKey || raw.clientSubmissionId || req.headers?.['x-idempotency-key'] || '').trim();
    if (suppliedKey && !isValidIdempotencyKey(suppliedKey)) {
      emitStructuredLog({
        correlationId,
        state: LEAD_LIFECYCLE_STATES.VALIDATION_REJECTED,
        category: EVENT_CATEGORIES.SECURITY,
        severity: EVENT_SEVERITY.WARN,
        message: 'Validation rejected: Malformed idempotency key'
      });
      return res.status(400).json({ success: false, correlationId, error: 'INVALID_IDEMPOTENCY_KEY' });
    }
    const idempotencyKey = suppliedKey || `IDEMP-${crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex')}`;

    const canonicalLoanCategory = normalizeLoanCategory(rawLoanType);
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const leadId = raw.leadId || `AVL-${dateStr}-${Math.floor(100000 + Math.random() * 900000)}`;
    const submissionHash = hashSubmissionData(name, phoneData.raw10);

    // ── LIFECYCLE STATE 3: ACCEPTED_FOR_PROCESSING ──
    emitStructuredLog({
      correlationId,
      state: LEAD_LIFECYCLE_STATES.ACCEPTED_FOR_PROCESSING,
      category: EVENT_CATEGORIES.LEAD_INGESTION,
      severity: EVENT_SEVERITY.INFO,
      clientSubmissionId: idempotencyKey,
      leadId,
      message: 'Lead input verified and accepted for downstream processing',
      metadata: { submissionHash, loanCategory: canonicalLoanCategory }
    });

    // Public Lead Capture Hold & Staging Canary Guard (Operational Event inside ACCEPTED_FOR_PROCESSING)
    const canaryPermitted = isStagingCanaryPermitted(req);

    if (isLeadCaptureHoldActive() && !canaryPermitted) {
      emitStructuredLog({
        correlationId,
        state: LEAD_LIFECYCLE_STATES.ACCEPTED_FOR_PROCESSING,
        category: EVENT_CATEGORIES.SYSTEM_HOLD,
        severity: EVENT_SEVERITY.WARN,
        clientSubmissionId: idempotencyKey,
        leadId,
        message: 'Lead capture hold active: enquiry returned HTTP 503 fail-closed'
      });

      return res.status(503).json({
        success: false,
        hold: true,
        persisted: false,
        leadId,
        correlationId,
        status: 'LEAD_CAPTURE_TEMPORARILY_HELD',
        error: 'LEAD_CAPTURE_HOLD',
        message: 'Online automated enquiry submission is temporarily held for scheduled systems verification. Please contact Senior Loan Advisor Sachin Shinde directly on WhatsApp (+91 91756 35165) or phone.',
        contact: HOLD_CONTACT_INFO
      });
    }

    if (canaryPermitted && !process.env.STAGING_CRM_ENDPOINT) {
      emitStructuredLog({
        correlationId,
        state: LEAD_LIFECYCLE_STATES.PERSISTENCE_FAILED,
        category: EVENT_CATEGORIES.SYSTEM,
        severity: EVENT_SEVERITY.ERROR,
        clientSubmissionId: idempotencyKey,
        leadId,
        message: 'Staging configuration missing: STAGING_CRM_ENDPOINT undefined'
      });
      return res.status(503).json({
        success: false,
        persisted: false,
        leadId,
        correlationId,
        status: 'STAGING_CONFIGURATION_MISSING',
        error: 'STAGING_CONFIGURATION_MISSING',
        message: 'Staging canary endpoint is not configured (missing STAGING_CRM_ENDPOINT).'
      });
    }

    // ── ENDPOINT+OPERATION SCOPED ATOMIC IDEMPOTENCY CLAIM (IP-INDEPENDENT) ──
    const scopedKey = buildScopedKey({
      endpoint: 'api-save-lead',
      operation: 'create-lead',
      idempotencyKey
    });
    const payloadHash = computePayloadHash({
      name,
      phone: phoneData.raw10,
      email,
      loanType: canonicalLoanCategory,
      amount: raw.amount || raw.requestedAmount || '',
      city
    });

    let claim;
    try {
      claim = await claimSubmission({ scopedKey, payloadHash });
    } catch (idemErr) {
      emitStructuredLog({
        correlationId,
        state: LEAD_LIFECYCLE_STATES.PERSISTENCE_FAILED,
        category: EVENT_CATEGORIES.SYSTEM,
        severity: EVENT_SEVERITY.CRITICAL,
        clientSubmissionId: idempotencyKey,
        leadId,
        message: `Idempotency store unavailable (fail-closed): ${idemErr.code || 'STORE_ERROR'}`
      });
      dispatchOperationalAlert({
        correlationId,
        state: LEAD_LIFECYCLE_STATES.PERSISTENCE_FAILED,
        category: EVENT_CATEGORIES.SYSTEM,
        severity: EVENT_SEVERITY.CRITICAL,
        message: `Idempotency store failure (${idemErr.code || 'STORE_ERROR'})`
      }).catch(() => {});
      return res.status(503).json({
        success: false,
        persisted: false,
        correlationId,
        status: LEAD_LIFECYCLE_STATES.PERSISTENCE_FAILED,
        error: 'IDEMPOTENCY_STORE_UNAVAILABLE'
      });
    }

    if (claim.outcome === IDEMPOTENCY_OUTCOMES.PAYLOAD_MISMATCH) {
      emitStructuredLog({
        correlationId,
        state: LEAD_LIFECYCLE_STATES.VALIDATION_REJECTED,
        category: EVENT_CATEGORIES.SECURITY,
        severity: EVENT_SEVERITY.WARN,
        clientSubmissionId: idempotencyKey,
        message: 'Idempotency key reused with mismatched payload'
      });
      return res.status(409).json({
        success: false,
        correlationId,
        error: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
        message: 'Idempotency key cannot be reused with a different enquiry payload.'
      });
    }

    if (claim.outcome === IDEMPOTENCY_OUTCOMES.IN_PROGRESS) {
      res.setHeader('Retry-After', String(claim.retryAfterSec || 5));
      emitStructuredLog({
        correlationId,
        state: LEAD_LIFECYCLE_STATES.DUPLICATE_SUPPRESSED,
        category: EVENT_CATEGORIES.LEAD_INGESTION,
        severity: EVENT_SEVERITY.INFO,
        clientSubmissionId: idempotencyKey,
        message: 'Concurrent duplicate request suppressed while original claim is in progress'
      });
      return res.status(409).json({
        success: false,
        correlationId,
        inProgress: true,
        status: LEAD_LIFECYCLE_STATES.DUPLICATE_SUPPRESSED,
        error: 'REQUEST_IN_PROGRESS',
        retryAfter: claim.retryAfterSec || 5
      });
    }

    if (claim.outcome === IDEMPOTENCY_OUTCOMES.RETRY_LIMIT) {
      emitStructuredLog({
        correlationId,
        state: LEAD_LIFECYCLE_STATES.VALIDATION_REJECTED,
        category: EVENT_CATEGORIES.RATE_LIMIT,
        severity: EVENT_SEVERITY.WARN,
        clientSubmissionId: idempotencyKey,
        message: 'Idempotency retry limit exceeded'
      });
      return res.status(429).json({
        success: false,
        correlationId,
        error: 'IDEMPOTENCY_RETRY_LIMIT_EXCEEDED',
        message: 'Maximum retry attempts reached for this enquiry. Please start a new enquiry.'
      });
    }

    if (claim.outcome === IDEMPOTENCY_OUTCOMES.COMPLETED) {
      emitStructuredLog({
        correlationId,
        state: LEAD_LIFECYCLE_STATES.DUPLICATE_SUPPRESSED,
        category: EVENT_CATEGORIES.LEAD_INGESTION,
        severity: EVENT_SEVERITY.INFO,
        clientSubmissionId: idempotencyKey,
        leadId: claim.leadId,
        message: 'Duplicate submission absorbed safely within idempotency window'
      });
      return res.status(200).json({
        success: true,
        persisted: true,
        correlationId,
        idempotencyHit: true,
        leadId: claim.leadId,
        verifiedRowNumber: claim.rowNumber,
        message: 'Duplicate submission absorbed safely. Your enquiry is already being processed.',
        status: LEAD_LIFECYCLE_STATES.DUPLICATE_SUPPRESSED
      });
    }

    // ── LIFECYCLE STATE 4: HANDOFF_PENDING (GOOGLE SHEETS ONLY — PHASE 3B) ──
    // Strictly NO MongoDB, NO local JSON, NO HubSpot/Zapier/Pabbly/PickyAssist/CRM forwarding.
    emitStructuredLog({
      correlationId,
      state: LEAD_LIFECYCLE_STATES.HANDOFF_PENDING,
      category: EVENT_CATEGORIES.GATEWAY_HANDOFF,
      severity: EVENT_SEVERITY.INFO,
      clientSubmissionId: idempotencyKey,
      leadId,
      message: 'Dispatching validated lead strictly to Google Sheets'
    });

    const gsResult = await defaultGoogleSheetsLeadStore.appendLead({
      leadId,
      name,
      phone: phoneData.raw10,
      email,
      city,
      state,
      loanType: canonicalLoanCategory,
      requestedAmount: raw.amount || raw.requestedAmount || '',
      monthlyIncome: raw.monthlyIncome || '',
      employmentType: raw.employmentType || raw.customerProfile || 'Salaried',
      source: raw.source || raw.utm_source || 'WEBSITE',
      campaign: raw.campaign || raw.utm_campaign || 'DIRECT',
      utmSource: raw.utm_source || raw.utmSource || 'website',
      utmMedium: raw.utm_medium || raw.utmMedium || 'web_form',
      utmCampaign: raw.utm_campaign || raw.utmCampaign || '',
      utmContent: raw.utm_content || raw.utmContent || '',
      utmTerm: raw.utm_term || raw.utmTerm || '',
      consent: true,
      consentStatus: 'GRANTED',
      consentTimestamp: new Date().toISOString(),
      idempotencyKey
    }, {
      category: canonicalLoanCategory,
      rejectFormulaInjection: true
    });

    const resolvedLeadId = gsResult.leadId || leadId;
    const verifiedRowNumber = gsResult.rowNumber || null;
    const syncResults = {
      googleSheets: Boolean(gsResult.ok && gsResult.persisted && verifiedRowNumber !== null),
      crm: false,
      googleWebApp: false,
      pabbly: false,
      pickyAssist: false
    };
    const canonicalPersisted = syncResults.googleSheets;

    if (!canonicalPersisted) {
      const isTimeout = gsResult.error === 'GOOGLE_SHEETS_TIMEOUT';
      try {
        await failSubmission({ scopedKey, token: claim.token, uncertain: isTimeout });
      } catch {}

      emitStructuredLog({
        correlationId,
        state: LEAD_LIFECYCLE_STATES.PERSISTENCE_FAILED,
        category: EVENT_CATEGORIES.GATEWAY_HANDOFF,
        severity: EVENT_SEVERITY.CRITICAL,
        clientSubmissionId: idempotencyKey,
        leadId: resolvedLeadId,
        durationMs: Date.now() - startTime,
        message: `Google Sheets persistence failed: ${gsResult.error || 'UNCONFIRMED'}`
      });

      return res.status(gsResult.status || 503).json({
        success: false,
        persisted: false,
        uncertain: isTimeout,
        leadId: resolvedLeadId,
        correlationId,
        status: LEAD_LIFECYCLE_STATES.PERSISTENCE_FAILED,
        nextState: LEAD_LIFECYCLE_STATES.RETRY_PENDING,
        syncResults,
        error: gsResult.error || 'GOOGLE_SHEETS_UNAVAILABLE',
        message: gsResult.message || 'We could not confirm registration of your enquiry in Google Sheets right now. Please try again later or contact us directly on WhatsApp at +91 91756 35165.'
      });
    }

    try {
      await completeSubmission({ scopedKey, token: claim.token, leadId: resolvedLeadId, rowNumber: verifiedRowNumber });
    } catch {}

    emitStructuredLog({
      correlationId,
      state: LEAD_LIFECYCLE_STATES.PERSISTENCE_CONFIRMED,
      category: EVENT_CATEGORIES.GATEWAY_HANDOFF,
      severity: EVENT_SEVERITY.INFO,
      clientSubmissionId: idempotencyKey,
      leadId: resolvedLeadId,
      durationMs: Date.now() - startTime,
      message: 'Enquiry successfully registered and physically confirmed in Google Sheets',
      metadata: { rowNumber: verifiedRowNumber }
    });

    return res.status(gsResult.duplicate ? 200 : 201).json({
      success: true,
      persisted: true,
      duplicate: Boolean(gsResult.duplicate),
      destination: 'GOOGLE_SHEETS',
      leadId: resolvedLeadId,
      correlationId,
      status: LEAD_LIFECYCLE_STATES.PERSISTENCE_CONFIRMED,
      productCategory: canonicalLoanCategory,
      assignedAdvisor: 'Sachin Shinde',
      verifiedRowNumber,
      syncResults,
      acknowledged: true,
      message: 'Thank you for contacting AVANI LOAN SERVICES. Your enquiry has been recorded.'
    });
  } catch (error) {
    emitStructuredLog({
      correlationId,
      state: LEAD_LIFECYCLE_STATES.PERSISTENCE_FAILED,
      category: EVENT_CATEGORIES.SYSTEM,
      severity: EVENT_SEVERITY.CRITICAL,
      durationMs: Date.now() - startTime,
      message: `Internal exception in lead intake pipeline: ${error.message}`
    });

    dispatchOperationalAlert({
      correlationId,
      state: LEAD_LIFECYCLE_STATES.PERSISTENCE_FAILED,
      category: EVENT_CATEGORIES.SYSTEM,
      severity: EVENT_SEVERITY.CRITICAL,
      message: `Internal exception in lead intake handler: ${error.message}`
    }).catch(() => {});

    return res.status(500).json({
      success: false,
      correlationId,
      error: 'An unexpected error occurred while processing your enquiry. Please contact +91 91756 35165.'
    });
  }
}
