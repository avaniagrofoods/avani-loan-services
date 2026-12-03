// src/lib/syncLeads.js  (Phase 9.6.3 — client retry contract, double-click dedup & storage fallback)
// - Zero hardcoded external URLs; zero PII in console or sessionStorage
// - Transport retry (same payload) reuses submission key; editing enquiry mints a new key
// - Concurrent double-clicks / retry button mashing share the in-flight Promise per payload signature
// - Storage: sessionStorage survives same-tab refresh & network switch; does NOT survive tab-close or device restart.

import { isLeadCaptureHoldActive, HOLD_CONTACT_INFO } from '../config/leadCaptureHold.js';

const STORAGE_KEY = 'avani_pending_sub_meta';
const LEGACY_KEY = 'avani_pending_sub_id';
const inFlightBySig = new Map();
let inMemoryFallback = null;

export function computeClientPayloadSignature(data) {
  const s = [
    String(data?.name || '').trim().toLowerCase().replace(/\s+/g, ' '),
    String(data?.phone || '').replace(/\D/g, '').slice(-10),
    String(data?.email || '').trim().toLowerCase(),
    String(data?.loanType || '').trim().toUpperCase(),
    String(data?.amount || '').trim(),
    String(data?.city || '').trim().toLowerCase()
  ].join('|');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

function mintSubmissionId() {
  return (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : `ENQ-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function readMeta(storage) {
  if (storage) {
    try {
      const raw = storage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {}
  }
  return inMemoryFallback;
}

function writeMeta(meta, storage) {
  inMemoryFallback = meta;
  if (storage) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(meta));
      storage.setItem(LEGACY_KEY, meta.id);
    } catch {}
  }
}

export function resolveClientSubmissionId(data, storage = (typeof window !== 'undefined' ? window.sessionStorage : null)) {
  const explicit = data?.clientSubmissionId || data?.idempotencyKey || data?.enquiryKey;
  if (explicit && /^[A-Za-z0-9._:-]{8,64}$/.test(String(explicit))) {
    return { id: String(explicit), isTransportRetry: false };
  }
  const sig = computeClientPayloadSignature(data);
  const parsed = readMeta(storage);
  if (parsed && parsed.sig === sig && /^[A-Za-z0-9._:-]{8,64}$/.test(String(parsed.id || ''))) {
    return { id: parsed.id, isTransportRetry: true, state: parsed.state || 'UNCERTAIN' };
  }
  const freshId = mintSubmissionId();
  writeMeta({ id: freshId, sig, state: 'IN_FLIGHT', ts: Date.now() }, storage);
  return { id: freshId, isTransportRetry: false, state: 'IN_FLIGHT' };
}

export function getPendingSubmissionState(data, storage = (typeof window !== 'undefined' ? window.sessionStorage : null)) {
  const sig = computeClientPayloadSignature(data);
  const parsed = readMeta(storage);
  return parsed && parsed.sig === sig ? parsed : null;
}

export function clearPendingSubmissionId(storage = (typeof window !== 'undefined' ? window.sessionStorage : null)) {
  inMemoryFallback = null;
  if (!storage) return;
  try {
    storage.removeItem(STORAGE_KEY);
    storage.removeItem(LEGACY_KEY);
  } catch {}
}

export const syncLeadData = async (data) => {
  if (!data || data.consent !== true) {
    return { ok: false, reason: 'EXPLICIT_CONSENT_REQUIRED' };
  }
  if (isLeadCaptureHoldActive()) {
    return { ok: false, hold: true, reason: 'LEAD_CAPTURE_HOLD', message: HOLD_CONTACT_INFO.message, contact: HOLD_CONTACT_INFO };
  }

  const sig = computeClientPayloadSignature(data);
  if (inFlightBySig.has(sig)) {
    return inFlightBySig.get(sig); // Prevent duplicate concurrent request from double-clicking
  }

  const storage = typeof window !== 'undefined' ? window.sessionStorage : null;
  const { id: clientSubmissionId } = resolveClientSubmissionId(data, storage);

  const sanitizedPayload = {
    name: String(data.name || '').trim(),
    phone: String(data.phone || '').trim(),
    email: String(data.email || '').trim(),
    loanType: String(data.loanType || '').trim(),
    amount: String(data.amount || '').trim(),
    city: String(data.city || '').trim(),
    consent: true,
    consentTimestamp: new Date().toISOString(),
    source: String(data.source || 'Website_Enquiry').trim(),
    clientSubmissionId,
    idempotencyKey: clientSubmissionId,
    enquiryKey: clientSubmissionId
  };

  const p = (async () => {
    try {
      const response = await fetch('/api/save-lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sanitizedPayload)
      });
      const result = await response.json().catch(() => ({}));
      if (response.status === 503 && result.hold) {
        return { ok: false, hold: true, reason: 'LEAD_CAPTURE_HOLD', message: result.message, contact: result.contact };
      }
      if (response.ok || (response.status >= 400 && response.status < 500 && response.status !== 409)) {
        clearPendingSubmissionId(storage);
      } else {
        writeMeta({ id: clientSubmissionId, sig, state: 'UNCERTAIN', ts: Date.now() }, storage);
      }
      return { ok: response.ok, status: response.status, data: result };
    } catch {
      writeMeta({ id: clientSubmissionId, sig, state: 'UNCERTAIN', ts: Date.now() }, storage);
      return { ok: false, reason: 'NETWORK_UNAVAILABLE', retryable: true };
    } finally {
      inFlightBySig.delete(sig);
    }
  })();

  inFlightBySig.set(sig, p);
  return p;
};
