// src/lib/observability.js  (Phase 9.6.1 — hardened alerting, redaction & lifecycle)
// Provides:
//   - Strict Canonical 8-Stage Lead Lifecycle State Machine
//   - Structured non-PII JSON audit logging with correlation tracing
//   - Alert webhook dispatcher with URL/response validation, bounded retries,
//     instance-local cooldown (explicitly scoped), recursive guard & PII redaction

import crypto from 'node:crypto';

export const LEAD_LIFECYCLE_STATES = Object.freeze({
  RECEIVED: 'RECEIVED',
  VALIDATION_REJECTED: 'VALIDATION_REJECTED',
  ACCEPTED_FOR_PROCESSING: 'ACCEPTED_FOR_PROCESSING',
  HANDOFF_PENDING: 'HANDOFF_PENDING',
  PERSISTENCE_CONFIRMED: 'PERSISTENCE_CONFIRMED',
  PERSISTENCE_FAILED: 'PERSISTENCE_FAILED',
  RETRY_PENDING: 'RETRY_PENDING',
  DUPLICATE_SUPPRESSED: 'DUPLICATE_SUPPRESSED'
});

export const EVENT_SEVERITY = Object.freeze({
  INFO: 'INFO',
  WARN: 'WARN',
  ERROR: 'ERROR',
  CRITICAL: 'CRITICAL'
});

export const EVENT_CATEGORIES = Object.freeze({
  LEAD_INGESTION: 'LEAD_INGESTION',
  RATE_LIMIT: 'RATE_LIMIT',
  SECURITY: 'SECURITY',
  GATEWAY_HANDOFF: 'GATEWAY_HANDOFF',
  SYSTEM_HOLD: 'SYSTEM_HOLD',
  DATABASE: 'DATABASE',
  SYSTEM: 'SYSTEM'
});

export const OBSERVABILITY_CONFIG = Object.freeze({
  ALERT_COOLDOWN_MS: 300000,    // 5 minutes instance-local cooldown per signature
  MAX_ALERT_RETRIES: 2,         // 1 initial + 2 retries = 3 attempts max
  ALERT_TIMEOUT_MS: 4000
});

// Instance-local alert cooldown cache (NOT shared across serverless instances)
const alertCooldownCache = new Map();

// Guard to prevent recursive alert loops if alert dispatching itself fails
let isDispatchingAlert = false;

export function isValidStateTransition(fromState, toState) {
  const S = LEAD_LIFECYCLE_STATES;
  const allowedTransitions = {
    [S.RECEIVED]: [S.VALIDATION_REJECTED, S.DUPLICATE_SUPPRESSED, S.ACCEPTED_FOR_PROCESSING],
    [S.VALIDATION_REJECTED]: [],
    [S.DUPLICATE_SUPPRESSED]: [],
    [S.ACCEPTED_FOR_PROCESSING]: [S.HANDOFF_PENDING, S.PERSISTENCE_FAILED],
    [S.HANDOFF_PENDING]: [S.PERSISTENCE_CONFIRMED, S.PERSISTENCE_FAILED],
    [S.PERSISTENCE_CONFIRMED]: [],
    [S.PERSISTENCE_FAILED]: [S.RETRY_PENDING],
    [S.RETRY_PENDING]: [S.HANDOFF_PENDING, S.PERSISTENCE_FAILED]
  };
  return (allowedTransitions[fromState] || []).includes(toState);
}

export function hashSubmissionData(name, phone) {
  const cleanPhone = String(phone || '').replace(/\D/g, '');
  const cleanName = String(name || '').trim().toLowerCase();
  return crypto.createHash('sha256').update(`${cleanName}:${cleanPhone}`).digest('hex').slice(0, 16);
}

/**
 * Redacts phone numbers, emails, Bearer tokens, and webhook URLs from free-text messages.
 */
export function redactSensitiveText(text) {
  let s = String(text || '');
  s = s.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  s = s.replace(/https?:\/\/hooks\.[^\s]+/gi, 'https://[REDACTED_WEBHOOK]');
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]');
  s = s.replace(/(?:\+?91[\s-]?)?[6-9]\d{9}\b/g, '[REDACTED_PHONE]');
  return s;
}

export function sanitizeMetadata(metadata = {}) {
  if (!metadata || typeof metadata !== 'object') return {};
  const sanitized = { ...metadata };
  const sensitiveKeys = ['name', 'fullName', 'phone', 'mobile', 'whatsapp', 'email', 'secret', 'token', 'salt', 'sheetId', 'spreadsheetId', 'password', 'authorization', 'webhook'];
  for (const key of Object.keys(sanitized)) {
    const lowerKey = key.toLowerCase();
    if (sensitiveKeys.some(s => lowerKey.includes(s.toLowerCase()))) {
      sanitized[key] = '[REDACTED]';
    } else if (typeof sanitized[key] === 'string') {
      sanitized[key] = redactSensitiveText(sanitized[key]);
    }
  }
  return sanitized;
}

export function createStructuredLog(params = {}) {
  const {
    correlationId,
    state,
    category,
    severity = EVENT_SEVERITY.INFO,
    message,
    clientSubmissionId,
    leadId,
    durationMs,
    metadata = {}
  } = params;

  return {
    timestamp: new Date().toISOString(),
    service: 'avani-loan-services-website',
    environment: process.env.APP_ENV || process.env.NODE_ENV || 'development',
    correlationId: correlationId || `CORR-SYS-${Date.now()}`,
    state: state || LEAD_LIFECYCLE_STATES.RECEIVED,
    category: category || EVENT_CATEGORIES.LEAD_INGESTION,
    severity,
    message: redactSensitiveText(message || ''),
    clientSubmissionId: clientSubmissionId || null,
    leadId: leadId || null,
    durationMs: typeof durationMs === 'number' ? durationMs : null,
    metadata: sanitizeMetadata(metadata)
  };
}

export function emitStructuredLog(params = {}) {
  const logEntry = createStructuredLog(params);
  const jsonStr = JSON.stringify(logEntry);
  if (logEntry.severity === EVENT_SEVERITY.ERROR || logEntry.severity === EVENT_SEVERITY.CRITICAL) {
    console.error(jsonStr);
  } else if (logEntry.severity === EVENT_SEVERITY.WARN) {
    console.warn(jsonStr);
  } else {
    console.log(jsonStr);
  }
  return logEntry;
}

export function clearAlertCooldownCache() {
  alertCooldownCache.clear();
}

export function validateWebhookUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { valid: false, reason: 'ALERT_SUPPRESSED_NO_WEBHOOK_CONFIGURED' };
  }
  let u;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: 'INVALID_WEBHOOK_CONFIG' };
  }
  const isLocal = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal)) {
    return { valid: false, reason: 'INVALID_WEBHOOK_CONFIG' };
  }
  if (u.username || u.password) {
    return { valid: false, reason: 'INVALID_WEBHOOK_CONFIG' };
  }
  return { valid: true, url: u.toString() };
}

/**
 * Dispatches an external alert to an operational webhook with instance-local deduplication and cooldown.
 * Never throws; never leaks secrets or PII; never triggers recursive alert loops.
 */
export async function dispatchOperationalAlert(params = {}) {
  if (isDispatchingAlert) {
    return { dispatched: false, reason: 'RECURSIVE_DISPATCH_PREVENTED' };
  }

  const logEntry = createStructuredLog(params);
  const urlCheck = validateWebhookUrl(process.env.ALERT_WEBHOOK_URL);
  if (!urlCheck.valid) {
    return {
      dispatched: false,
      reason: urlCheck.reason,
      cooldownScope: 'INSTANCE_LOCAL',
      logEntry
    };
  }

  const now = typeof params.now === 'number' ? params.now : Date.now();
  const cooldownMs = typeof params.cooldownMs === 'number' ? params.cooldownMs : OBSERVABILITY_CONFIG.ALERT_COOLDOWN_MS;
  const timeoutMs = typeof params.timeoutMs === 'number' ? params.timeoutMs : OBSERVABILITY_CONFIG.ALERT_TIMEOUT_MS;
  const maxRetries = typeof params.maxRetries === 'number' ? params.maxRetries : OBSERVABILITY_CONFIG.MAX_ALERT_RETRIES;

  const alertSignature = `${logEntry.severity}:${logEntry.category}:${logEntry.message}`;
  const lastDispatched = alertCooldownCache.get(alertSignature);

  if (lastDispatched !== undefined && (now - lastDispatched < cooldownMs)) {
    return {
      dispatched: false,
      reason: 'ALERT_COOLDOWN_ACTIVE',
      cooldownScope: 'INSTANCE_LOCAL',
      cooldownRemainingMs: cooldownMs - (now - lastDispatched),
      logEntry
    };
  }

  isDispatchingAlert = true;

  try {
    const payload = {
      text: `*[ALS ALERT: ${logEntry.severity}]* ${logEntry.category}\n` +
            `• State: \`${logEntry.state}\`\n` +
            `• Message: ${logEntry.message}\n` +
            `• Correlation ID: \`${logEntry.correlationId}\`\n` +
            `• Timestamp: ${logEntry.timestamp}`
    };

    let attempts = 0;
    let success = false;
    let lastError = null;
    let statusCode = null;

    while (attempts <= maxRetries && !success) {
      attempts += 1;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const res = await fetch(urlCheck.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal
        });
        clearTimeout(timeoutId);
        statusCode = res.status;

        if (res.status === 401 || res.status === 403) {
          lastError = `AUTH_REJECTED_HTTP_${res.status}`;
          break; // Do not retry rejected credentials
        }

        const bodyText = await res.text().catch(() => '');
        const ct = String(res.headers?.get?.('content-type') || '').toLowerCase();

        if (!res.ok) {
          lastError = `HTTP_${res.status}`;
          continue;
        }

        // Validate response body when JSON is declared or non-trivial text is returned
        if (ct.includes('application/json')) {
          let parsed;
          try { parsed = JSON.parse(bodyText); } catch {
            lastError = 'INVALID_RESPONSE_BODY';
            continue;
          }
          if (!parsed || typeof parsed !== 'object' || parsed.ok === false || parsed.error) {
            lastError = 'INVALID_RESPONSE_BODY';
            continue;
          }
        } else if (bodyText && bodyText.trim().toLowerCase() !== 'ok' && bodyText.trim().startsWith('<')) {
          lastError = 'INVALID_RESPONSE_BODY';
          continue;
        }

        success = true;
        alertCooldownCache.set(alertSignature, now);
      } catch (err) {
        clearTimeout(timeoutId);
        lastError = err && err.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR';
      }
    }

    return {
      dispatched: success,
      attempts,
      statusCode,
      cooldownScope: 'INSTANCE_LOCAL',
      reason: success ? 'DISPATCH_SUCCESS' : lastError,
      logEntry
    };
  } finally {
    isDispatchingAlert = false;
  }
}
