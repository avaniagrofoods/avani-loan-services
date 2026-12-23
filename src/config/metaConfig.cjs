'use strict';

const crypto = require('crypto');
const {
  resolveCanonicalMetaToken,
  validateMetaProductionConfig,
  sanitizeErrorText,
} = require('../services/metaWhatsAppTemplateService.cjs');

/**
 * Resolve active provider mode. Defaults to 'mock' unless explicitly set to 'live'.
 * Missing or unrecognized configuration never auto-switches to live mode.
 */
function getProviderMode(env = process.env) {
  const raw = env && env.PROVIDER_MODE ? String(env.PROVIDER_MODE).trim().toLowerCase() : '';
  return raw === 'live' ? 'live' : 'mock';
}

/**
 * Validate numeric Meta/WhatsApp asset ID without invented fallbacks.
 */
function validateNumericAssetId(rawVal, varName) {
  const val = rawVal === undefined || rawVal === null ? '' : String(rawVal).trim();
  if (!val) {
    return { valid: false, value: null, code: `MISSING_${varName}` };
  }
  if (!/^\d{6,30}$/.test(val) || /^0+$/.test(val)) {
    return { valid: false, value: null, code: `INVALID_${varName}` };
  }
  return { valid: true, value: val, code: null };
}

function resolvePhoneNumberId(env = process.env) {
  return validateNumericAssetId(env.WHATSAPP_PHONE_NUMBER_ID, 'WHATSAPP_PHONE_NUMBER_ID');
}

function resolveWabaId(env = process.env) {
  const canonical = env.META_WABA_ID !== undefined ? String(env.META_WABA_ID).trim() : '';
  const legacy = env.WHATSAPP_BUSINESS_ACCOUNT_ID !== undefined ? String(env.WHATSAPP_BUSINESS_ACCOUNT_ID).trim() : '';
  if (canonical && legacy && canonical !== legacy) {
    return { valid: false, value: null, code: 'META_WABA_ID_CONFLICT' };
  }
  return validateNumericAssetId(canonical || legacy, 'META_WABA_ID');
}

function resolveGraphApiVersion(env = process.env) {
  const ver = env && env.GRAPH_API_VERSION ? String(env.GRAPH_API_VERSION).trim() : '';
  if (!ver) {
    return { valid: false, version: null, code: 'MISSING_GRAPH_API_VERSION' };
  }
  if (!/^v\d+\.\d+$/.test(ver)) {
    return { valid: false, version: null, code: 'INVALID_GRAPH_API_VERSION' };
  }
  return { valid: true, version: ver, code: null };
}

/**
 * Resolve canonical webhook verification token (META_WHATSAPP_VERIFY_TOKEN).
 * Allows controlled compatibility with META_WEBHOOK_VERIFY_TOKEN only if non-conflicting.
 * Never uses hardcoded fallbacks.
 */
function resolveWebhookVerifyToken(env = process.env) {
  const canonical = env && env.META_WHATSAPP_VERIFY_TOKEN !== undefined
    ? String(env.META_WHATSAPP_VERIFY_TOKEN).trim()
    : '';
  const alias = env && env.META_WEBHOOK_VERIFY_TOKEN !== undefined
    ? String(env.META_WEBHOOK_VERIFY_TOKEN).trim()
    : '';

  if (canonical && alias && canonical !== alias) {
    return { valid: false, token: null, code: 'WEBHOOK_VERIFY_TOKEN_CONFLICT' };
  }
  const resolved = canonical || alias;
  if (!resolved) {
    return { valid: false, token: null, code: 'MISSING_WEBHOOK_VERIFY_TOKEN' };
  }
  return { valid: true, token: resolved, code: null };
}

/**
 * Constant-time string comparison for webhook verification tokens.
 */
function timingSafeVerifyToken(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Shared Express webhook challenge verification helper. Fails closed when unconfigured.
 */
function verifyWebhookChallenge(req, env = process.env) {
  const mode = req && req.query ? req.query['hub.mode'] : undefined;
  const token = req && req.query ? req.query['hub.verify_token'] : undefined;
  const challenge = req && req.query ? req.query['hub.challenge'] : undefined;

  const expected = resolveWebhookVerifyToken(env);
  if (!expected.valid || !expected.token) {
    return { ok: false, status: 503, code: expected.code || 'MISSING_WEBHOOK_VERIFY_TOKEN' };
  }
  if (!mode || typeof token !== 'string') {
    return { ok: false, status: 400, code: 'BAD_WEBHOOK_CHALLENGE_REQUEST' };
  }
  if (mode === 'subscribe' && timingSafeVerifyToken(token, expected.token)) {
    return { ok: true, status: 200, challenge: String(challenge || '') };
  }
  return { ok: false, status: 403, code: 'WEBHOOK_VERIFY_TOKEN_MISMATCH' };
}

module.exports = {
  getProviderMode,
  validateNumericAssetId,
  resolvePhoneNumberId,
  resolveWabaId,
  resolveGraphApiVersion,
  resolveWebhookVerifyToken,
  timingSafeVerifyToken,
  verifyWebhookChallenge,
  resolveCanonicalMetaToken,
  validateMetaProductionConfig,
  sanitizeErrorText,
};
