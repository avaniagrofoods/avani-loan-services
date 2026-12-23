const { createManagedStore } = require('../lib/rateLimitRegistry.cjs');
// src/routes/formTracking.cjs
// ─────────────────────────────────────────────────────────────────
// Express Router for Google Sheets-Only Website Lead Capture (Phase 3B)
// Strictly NO MongoDB, NO local JSON persistence, NO HubSpot/Zapier/CRM forwarding.
// ─────────────────────────────────────────────────────────────────
const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const { getWhatsAppProductLink } = require('../utils/marketingLinkLibrary.cjs');
const { isLeadCaptureHoldActive, HOLD_CONTACT_INFO } = require('../config/leadCaptureHold.cjs');
const { defaultGoogleSheetsLeadStore } = require('../lib/googleSheetsLeadStore.cjs');
const { requirePortalAuth, requirePermission } = require('../middleware/portalAuthMiddleware.cjs');
const { getAllLeads, updateLeadStatus } = require('../services/centralLeadEngine.cjs');

const leadSubmitLimiter = rateLimit({
  store: createManagedStore(),
  windowMs: 60 * 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? 500 : 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'RATE_LIMIT_EXCEEDED',
    message: 'Too many enquiry submissions. Please try again later.'
  }
});

// ── 1. POST /api/lead/submit (Google Sheets-Only Master Lead Capture) ───
router.post('/submit', leadSubmitLimiter, async (req, res) => {
  try {
    const rawData = req.body || {};

    // APR-033: Temporary Lead Capture Hold Enforcement (fail-closed)
    if (isLeadCaptureHoldActive()) {
      return res.status(503).json({
        success: false,
        hold: true,
        persisted: false,
        error: 'LEAD_CAPTURE_HOLD',
        message: 'Online application submission is temporarily held for scheduled systems verification. Please contact Senior Loan Advisor Sachin Shinde directly on WhatsApp (+91 91756 35165) or phone.',
        contact: HOLD_CONTACT_INFO
      });
    }

    const result = await defaultGoogleSheetsLeadStore.appendLead(rawData, {
      category: 'PRODUCT_APPLY',
      rejectFormulaInjection: true
    });

    if (!result.ok) {
      return res.status(result.status || 503).json({
        success: false,
        persisted: false,
        error: result.error,
        errors: result.errors,
        message: result.message || 'Unable to record enquiry in Google Sheets.'
      });
    }

    return res.status(result.duplicate ? 200 : 201).json({
      success: true,
      persisted: true,
      duplicate: Boolean(result.duplicate),
      destination: 'GOOGLE_SHEETS',
      leadId: result.leadId,
      rowNumber: result.rowNumber,
      message: 'Thank you for contacting AVANI LOAN SERVICES. Your enquiry has been recorded.',
      whatsAppUrl: getWhatsAppProductLink(rawData.loanType || rawData.loanProduct || 'Personal Loan')
    });
  } catch {
    return res.status(500).json({ success: false, persisted: false, error: 'INTERNAL_SERVER_ERROR' });
  }
});

// ── 2. GET /api/lead/all (Protected Admin Read-Only) ───────────
router.get('/all', requirePortalAuth, requirePermission('crm:read'), (req, res) => {
  try {
    const leads = getAllLeads();
    return res.json({
      success: true,
      totalLeads: leads.length,
      leads
    });
  } catch {
    return res.status(500).json({ success: false, error: 'INTERNAL_SERVER_ERROR' });
  }
});

// ── 3. POST /api/lead/status-update (Protected Admin Update) ───
router.post('/status-update', requirePortalAuth, requirePermission('crm:write'), (req, res) => {
  try {
    const { leadId, status, notes } = req.body || {};
    const result = updateLeadStatus(leadId, status, notes);

    if (!result) {
      return res.status(404).json({ success: false, error: 'Lead ID not found' });
    }

    return res.json({
      success: true,
      message: `Status updated to ${status} for ${leadId}`,
      lead: result.lead
    });
  } catch {
    return res.status(500).json({ success: false, error: 'INTERNAL_SERVER_ERROR' });
  }
});

module.exports = router;
