const { createManagedStore } = require('../lib/rateLimitRegistry.cjs');
// src/routes/publicEnquiryRoutes.cjs
// ─────────────────────────────────────────────────────────────────────────────
// AVANI LOAN SERVICES — PUBLIC ENQUIRY SYSTEMS (BUILDER & EDUCATION)
// Phase 3B Policy: Google Sheets-ONLY destination for all new enquiries.
// NO MongoDB Atlas writes, NO local JSON writes, NO third-party CRM forwarding.
// ─────────────────────────────────────────────────────────────────────────────

const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const { isLeadCaptureHoldActive, HOLD_CONTACT_INFO } = require('../config/leadCaptureHold.cjs');
const { defaultGoogleSheetsLeadStore } = require('../lib/googleSheetsLeadStore.cjs');

const enquiryLimiter = rateLimit({
  store: createManagedStore(),
  windowMs: 60 * 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? 500 : 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many enquiry submissions from this IP address. Please try again later or contact our desk directly.'
  }
});

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^[0-9+ \-()]{8,20}$/;

// 1. POST /api/portal/public/builder-enquiry
router.post('/builder-enquiry', enquiryLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    const { company_name, contact_person, official_email, business_telephone, city, privacy_acknowledgement } = body;

    if (!company_name || !String(company_name).trim()) {
      return res.status(400).json({ success: false, message: 'Company or builder name is required.' });
    }
    if (!contact_person || !String(contact_person).trim()) {
      return res.status(400).json({ success: false, message: 'Contact person name is required.' });
    }
    if (!official_email || !EMAIL_REGEX.test(String(official_email).trim())) {
      return res.status(400).json({ success: false, message: 'A valid official email address is required.' });
    }
    if (!business_telephone || !PHONE_REGEX.test(String(business_telephone).trim())) {
      return res.status(400).json({ success: false, message: 'A valid business telephone number is required.' });
    }
    if (!city || !String(city).trim()) {
      return res.status(400).json({ success: false, message: 'Operating city is required.' });
    }
    if (!privacy_acknowledgement) {
      return res.status(400).json({ success: false, message: 'Privacy policy acknowledgement is required to submit an enquiry.' });
    }

    const enquiryId = `ALS-ENQ-BLD-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

    // APR-033: Temporary Lead Capture Hold Enforcement (fail-closed)
    if (isLeadCaptureHoldActive()) {
      return res.status(503).json({
        success: false,
        hold: true,
        persisted: false,
        enquiry_id: enquiryId,
        error: 'LEAD_CAPTURE_HOLD',
        message: 'Online Builder Partnership enquiry submission is temporarily held for scheduled systems verification. Please contact Senior Loan Advisor Sachin Shinde directly on WhatsApp (+91 91756 35165) or phone.',
        contact: HOLD_CONTACT_INFO
      });
    }

    const result = await defaultGoogleSheetsLeadStore.appendLead({
      ...body,
      enquiry_id: enquiryId,
      loanType: body.partnership_interest || 'Builder Partnership',
      source: 'WEBSITE_BUILDER_ENQUIRY',
      consent: Boolean(privacy_acknowledgement)
    }, {
      category: 'BUILDER_ENQUIRY',
      requireOrganization: true,
      rejectFormulaInjection: true
    });

    if (!result.ok) {
      return res.status(result.status || 503).json({
        success: false,
        persisted: false,
        enquiry_id: enquiryId,
        error: result.error,
        message: result.message || 'We could not record your Builder Partnership enquiry in Google Sheets right now.'
      });
    }

    return res.status(result.duplicate ? 200 : 201).json({
      success: true,
      persisted: true,
      duplicate: Boolean(result.duplicate),
      destination: 'GOOGLE_SHEETS',
      enquiry_id: result.leadId,
      rowNumber: result.rowNumber,
      message: 'Thank you! Your Builder Partnership Enquiry has been recorded in Google Sheets.'
    });
  } catch {
    return res.status(500).json({ success: false, persisted: false, message: 'Internal server error while processing enquiry.' });
  }
});

// 2. POST /api/portal/public/education-enquiry
router.post('/education-enquiry', enquiryLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    const { institution_name, contact_person, designation, official_email, telephone, city, privacy_acknowledgement } = body;

    if (!institution_name || !String(institution_name).trim()) {
      return res.status(400).json({ success: false, message: 'Educational institution name is required.' });
    }
    if (!contact_person || !String(contact_person).trim()) {
      return res.status(400).json({ success: false, message: 'Authorized contact person name is required.' });
    }
    if (!designation || !String(designation).trim()) {
      return res.status(400).json({ success: false, message: 'Contact designation / management role is required.' });
    }
    if (!official_email || !EMAIL_REGEX.test(String(official_email).trim())) {
      return res.status(400).json({ success: false, message: 'A valid official email address is required.' });
    }
    if (!telephone || !PHONE_REGEX.test(String(telephone).trim())) {
      return res.status(400).json({ success: false, message: 'A valid telephone number is required.' });
    }
    if (!city || !String(city).trim()) {
      return res.status(400).json({ success: false, message: 'City is required.' });
    }
    if (!privacy_acknowledgement) {
      return res.status(400).json({ success: false, message: 'Privacy policy acknowledgement is required to submit an enquiry.' });
    }

    const enquiryId = `ALS-ENQ-EDU-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

    // APR-033: Temporary Lead Capture Hold Enforcement (fail-closed)
    if (isLeadCaptureHoldActive()) {
      return res.status(503).json({
        success: false,
        hold: true,
        persisted: false,
        enquiry_id: enquiryId,
        error: 'LEAD_CAPTURE_HOLD',
        message: 'Online Institutional Funding enquiry submission is temporarily held for scheduled systems verification. Please contact Senior Loan Advisor Sachin Shinde directly on WhatsApp (+91 91756 35165) or phone.',
        contact: HOLD_CONTACT_INFO
      });
    }

    const result = await defaultGoogleSheetsLeadStore.appendLead({
      ...body,
      enquiry_id: enquiryId,
      loanType: body.funding_requirement || 'Institutional Funding',
      source: 'WEBSITE_INSTITUTIONAL_ENQUIRY',
      consent: Boolean(privacy_acknowledgement)
    }, {
      category: 'INSTITUTIONAL_ENQUIRY',
      requireOrganization: true,
      rejectFormulaInjection: true
    });

    if (!result.ok) {
      return res.status(result.status || 503).json({
        success: false,
        persisted: false,
        enquiry_id: enquiryId,
        error: result.error,
        message: result.message || 'We could not record your Institutional Funding enquiry in Google Sheets right now.'
      });
    }

    return res.status(result.duplicate ? 200 : 201).json({
      success: true,
      persisted: true,
      duplicate: Boolean(result.duplicate),
      destination: 'GOOGLE_SHEETS',
      enquiry_id: result.leadId,
      rowNumber: result.rowNumber,
      message: 'Thank you! Your Institutional Funding Enquiry has been recorded in Google Sheets.'
    });
  } catch {
    return res.status(500).json({ success: false, persisted: false, message: 'Internal server error while processing enquiry.' });
  }
});

module.exports = router;
