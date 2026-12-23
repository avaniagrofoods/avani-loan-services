import { validateInstitutionalEnquiry, isLeadCaptureHeld } from '../src/lib/buildersInstitutional.js';
import { defaultGoogleSheetsLeadStore } from '../src/lib/googleSheetsLeadStore.js';

export function createSaveInstitutionalLeadHandler(store = defaultGoogleSheetsLeadStore) {
  return async function handler(req, res) {
    if (req.method !== 'POST') {
      return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
    }

    if (isLeadCaptureHeld(process.env.LEAD_CAPTURE_HOLD)) {
      return res.status(503).json({
        ok: false,
        hold: true,
        persisted: false,
        error: 'LEAD_CAPTURE_HOLD',
        message: 'Public lead capture is currently paused.'
      });
    }

    const validation = validateInstitutionalEnquiry(req.body);
    if (!validation.valid) {
      return res.status(400).json({
        ok: false,
        error: 'VALIDATION_FAILED',
        errors: validation.errors
      });
    }

    const correlationId = req.headers?.['x-correlation-id'] || `CORR-INST-${Date.now()}`;

    const result = await store.appendLead(req.body, {
      category: 'INSTITUTIONAL_ENQUIRY',
      requireOrganization: true,
      rejectFormulaInjection: true
    });

    if (!result.ok) {
      return res.status(result.status || 503).json({
        ok: false,
        persisted: false,
        error: result.error,
        correlationId,
        message: result.message || 'Enquiry could not be recorded in Google Sheets.'
      });
    }

    return res.status(result.duplicate ? 200 : 201).json({
      ok: true,
      persisted: true,
      duplicate: Boolean(result.duplicate),
      destination: 'GOOGLE_SHEETS',
      leadId: result.leadId,
      rowNumber: result.rowNumber,
      module: 'INSTITUTION_LEADS',
      correlationId,
      message: 'Institutional enquiry recorded in Google Sheets.'
    });
  };
}

export default createSaveInstitutionalLeadHandler();
