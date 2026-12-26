// src/services/authorizedIntegrationAdapters.cjs
// ─────────────────────────────────────────────────────────────────────────────
// AVANI LOAN SERVICES — SAFE ECOSYSTEM INTEGRATION ADAPTERS
// Covers: AVANI CRM, Meta Business, OMNIVA Private WhatsApp, AVANI AI Calling
// Hard Safety Locks:
//   - No credentials in code or responses
//   - Respects APR-033 LEAD_CAPTURE_HOLD
//   - Never writes new leads to MongoDB/JSON/HubSpot
//   - Returns CONFIGURATION_REQUIRED when env vars are missing
// ─────────────────────────────────────────────────────────────────────────────

const crypto = require('crypto');
const { isLeadCaptureHoldActive } = require('../config/leadCaptureHold.cjs');

let metaConfig = null;
try {
  metaConfig = require('../config/metaConfig.cjs');
} catch {
  metaConfig = null;
}

const ADAPTER_SPECS = [
  {
    id: 'avani_crm',
    name: 'AVANI AI CRM',
    direction: 'outbound_sync',
    requiredEnv: ['AVANI_CRM_BASE_URL', 'AVANI_CRM_SERVICE_TOKEN'],
    optionalEnv: ['AVANI_CRM_WEBHOOK_SECRET'],
    buildDryRunPayload(input = {}) {
      const idempotencyKey = crypto
        .createHash('sha256')
        .update(`${input.source || 'website'}:${input.loanType || 'general'}:${input.referenceId || 'synthetic'}`)
        .digest('hex')
        .slice(0, 24);
      return {
        source_project: 'avani_loan_services',
        idempotency_key: `als_${idempotencyKey}`,
        lead_type: String(input.loanType || 'personal_loan').slice(0, 64),
        city: String(input.city || 'Latur').slice(0, 64),
        stage: 'NEW_ENQUIRY',
        google_sheets_only_policy: true
      };
    }
  },
  {
    id: 'meta_business',
    name: 'Meta Business / WhatsApp Cloud',
    direction: 'bidirectional_messaging',
    requiredEnv: ['META_WHATSAPP_TOKEN', 'META_PHONE_NUMBER_ID'],
    optionalEnv: ['META_WABA_ID', 'META_APP_SECRET'],
    buildDryRunPayload(input = {}) {
      return {
        messaging_product: 'whatsapp',
        template_name: String(input.templateName || 'als_loan_acknowledgement').slice(0, 64),
        language_code: String(input.language || 'en').slice(0, 16),
        recipient_masked: '***REDACTED***'
      };
    }
  },
  {
    id: 'omniva_whatsapp',
    name: 'OMNIVA Private WhatsApp Engine',
    direction: 'outbound_notification',
    requiredEnv: ['OMNIVA_API_BASE_URL', 'OMNIVA_SERVICE_TOKEN'],
    optionalEnv: ['OMNIVA_INSTANCE_ID'],
    buildDryRunPayload(input = {}) {
      return {
        channel: 'omniva_private_wa',
        workflow: String(input.workflow || 'advisor_followup').slice(0, 64),
        language: String(input.language || 'mr').slice(0, 16),
        recipient_masked: '***REDACTED***'
      };
    }
  },
  {
    id: 'avani_ai_calling',
    name: 'AVANI AI Calling Agent',
    direction: 'outbound_voice_callback',
    requiredEnv: ['CALLING_AGENT_BASE_URL', 'CALLING_AGENT_SERVICE_TOKEN'],
    optionalEnv: ['CALLING_AGENT_ASSISTANT_ID'],
    buildDryRunPayload(input = {}) {
      return {
        channel: 'ai_voice_callback',
        language: String(input.language || 'marathi').slice(0, 16),
        campaign: String(input.campaign || 'als_loan_advisory').slice(0, 64),
        recipient_masked: '***REDACTED***'
      };
    }
  }
];

function checkEnvPresence(envNames = []) {
  const missing = [];
  for (const key of envNames) {
    if (key === 'META_WHATSAPP_TOKEN' && metaConfig?.accessToken) continue;
    if (key === 'META_PHONE_NUMBER_ID' && metaConfig?.phoneNumberId) continue;
    const val = process.env[key];
    if (!val || !String(val).trim()) {
      missing.push(key);
    }
  }
  return missing;
}

function getEcosystemStatus() {
  const holdActive = isLeadCaptureHoldActive();
  const adapters = ADAPTER_SPECS.map((spec) => {
    const missingEnv = checkEnvPresence(spec.requiredEnv);
    const configured = missingEnv.length === 0;
    return {
      id: spec.id,
      name: spec.name,
      direction: spec.direction,
      configured,
      status: configured ? (holdActive ? 'CONFIGURED_HOLD_ACTIVE' : 'READY') : 'CONFIGURATION_REQUIRED',
      missingEnv,
      liveDispatchLocked: holdActive || !configured,
      leadCaptureHoldActive: holdActive
    };
  });

  return {
    leadCaptureHoldActive: holdActive,
    googleSheetsOnlyLeadPolicy: true,
    adapters,
    checkedAt: new Date().toISOString()
  };
}

function runEcosystemDryRun(adapterId, input = {}) {
  const spec = ADAPTER_SPECS.find((a) => a.id === adapterId);
  if (!spec) {
    return {
      ok: false,
      status: 404,
      error: 'UNKNOWN_ADAPTER',
      message: 'Requested integration adapter does not exist.'
    };
  }

  const holdActive = isLeadCaptureHoldActive();
  const missingEnv = checkEnvPresence(spec.requiredEnv);
  const configured = missingEnv.length === 0;

  return {
    ok: true,
    adapterId: spec.id,
    name: spec.name,
    mode: 'DRY_RUN_NO_NETWORK_WRITE',
    status: configured ? (holdActive ? 'CONFIGURED_HOLD_ACTIVE' : 'READY') : 'CONFIGURATION_REQUIRED',
    configured,
    missingEnv,
    leadCaptureHoldActive: holdActive,
    sanitizedPayloadPreview: spec.buildDryRunPayload(input),
    executedAt: new Date().toISOString()
  };
}

module.exports = {
  ADAPTER_SPECS,
  getEcosystemStatus,
  runEcosystemDryRun
};
