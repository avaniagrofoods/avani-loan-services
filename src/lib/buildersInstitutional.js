/**
 * Builders & Developers and Institutional Funding Schemas, Validation & Workflow Stages
 * Phase 10A.2 — Project A (AVANI LOAN SERVICES Website)
 *
 * Note: AVANI LOAN SERVICES provides loan consultancy/advisory and assistance.
 * It is not a bank, NBFC, lender, or loan sanctioning authority.
 */

const BUILDER_FUNDING_CATEGORIES = [
  'CONSTRUCTION_FINANCE',
  'PROJECT_FINANCE',
  'LAND_ACQUISITION_FINANCE',
  'LOAN_AGAINST_PROPERTY',
  'BUSINESS_LOAN',
  'WORKING_CAPITAL',
  'BUILDER_FUNDING',
  'BALANCE_TRANSFER',
  'MORTGAGE_FINANCE',
  'OTHER_FUNDING_REQUIREMENTS'
];

const BUILDER_LEAD_STAGES = [
  'NEW',
  'CONTACT_PENDING',
  'CONTACTED',
  'QUALIFICATION_PENDING',
  'DOCUMENTS_PENDING',
  'SUBMITTED_TO_LENDER',
  'NEGOTIATION',
  'APPROVED',
  'DISBURSED',
  'REJECTED',
  'ON_HOLD',
  'CLOSED',
  'DUPLICATE'
];

const INSTITUTIONAL_CATEGORIES = [
  'SCHOOL',
  'COLLEGE',
  'UNIVERSITY',
  'EDUCATIONAL_TRUST',
  'EDUCATIONAL_SOCIETY',
  'COACHING_INSTITUTE',
  'SKILL_DEVELOPMENT_INSTITUTION',
  'TRAINING_CENTRE',
  'OTHER_ELIGIBLE_ORGANISATION'
];

const INSTITUTIONAL_FUNDING_CATEGORIES = [
  'SCHOOL_INFRASTRUCTURE_FINANCE',
  'COLLEGE_INFRASTRUCTURE_FINANCE',
  'BUILDING_CONSTRUCTION_FINANCE',
  'CLASSROOM_AND_FACILITY_EXPANSION',
  'LABORATORY_AND_EQUIPMENT_FINANCE',
  'HOSTEL_AND_CAMPUS_DEVELOPMENT_FINANCE',
  'WORKING_CAPITAL',
  'LOAN_AGAINST_PROPERTY',
  'BUSINESS_OR_INSTITUTIONAL_TERM_LOAN',
  'EDUCATION_INSTITUTION_EXPANSION_FINANCE',
  'OTHER_INSTITUTIONAL_FUNDING'
];

const INSTITUTIONAL_LEAD_STAGES = [
  'NEW',
  'CONTACT_PENDING',
  'CONTACTED',
  'INSTITUTION_VERIFICATION',
  'FUNDING_ASSESSMENT',
  'DOCUMENTS_PENDING',
  'SUBMITTED_TO_LENDER',
  'NEGOTIATION',
  'APPROVED',
  'DISBURSED',
  'REJECTED',
  'ON_HOLD',
  'CLOSED',
  'DUPLICATE'
];

function sanitizeForExport(value) {
  if (value === null || value === undefined) return '';
  const str = String(value).trim();
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function hasFormulaInjection(value) {
  if (typeof value !== 'string') return false;
  return /^[=+\-@\t\r]/.test(value.trim());
}

function isValidIndianMobile(mobile) {
  if (typeof mobile !== 'string') return false;
  const cleaned = mobile.replace(/[\s\-+]/g, '').replace(/^91/, '');
  return /^[6-9]\d{9}$/.test(cleaned);
}

function isValidEmail(email) {
  if (!email) return true; // optional unless required
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim());
}

function isValidPinCode(pin) {
  if (!pin) return true;
  return /^[1-9]\d{5}$/.test(String(pin).trim());
}

function isLeadCaptureHeld(envValue) {
  // Fail-closed: if missing, invalid, ambiguous, or 'true', hold is ACTIVE.
  if (envValue === undefined || envValue === null) return true;
  const normalized = String(envValue).trim().toLowerCase();
  if (normalized === 'false') return false;
  return true;
}

function validateBuilderEnquiry(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object') {
    return { valid: false, errors: ['Invalid request payload'] };
  }

  if (!payload.builderName || String(payload.builderName).trim().length < 2) {
    errors.push('Builder/company name is required');
  }
  if (!payload.contactPerson || String(payload.contactPerson).trim().length < 2) {
    errors.push('Contact person is required');
  }
  if (!isValidIndianMobile(payload.mobile)) {
    errors.push('Valid 10-digit Indian mobile number is required');
  }
  if (payload.email && !isValidEmail(payload.email)) {
    errors.push('Invalid email address');
  }
  if (payload.pinCode && !isValidPinCode(payload.pinCode)) {
    errors.push('Invalid 6-digit PIN code');
  }
  if (!payload.fundingPurpose || !BUILDER_FUNDING_CATEGORIES.includes(payload.fundingPurpose)) {
    errors.push('Valid builder funding purpose is required');
  }
  if (payload.fundingRequirement !== undefined && (isNaN(Number(payload.fundingRequirement)) || Number(payload.fundingRequirement) <= 0)) {
    errors.push('Funding requirement must be a positive number');
  }
  if (payload.consentGiven !== true) {
    errors.push('Explicit affirmative consent is required');
  }

  for (const [k, v] of Object.entries(payload)) {
    if (typeof v === 'string' && hasFormulaInjection(v)) {
      errors.push(`Invalid leading character in field: ${k}`);
    }
  }

  return { valid: errors.length === 0, errors };
}

function validateInstitutionalEnquiry(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object') {
    return { valid: false, errors: ['Invalid request payload'] };
  }

  if (!payload.institutionName || String(payload.institutionName).trim().length < 2) {
    errors.push('Institution name is required');
  }
  if (!payload.institutionCategory || !INSTITUTIONAL_CATEGORIES.includes(payload.institutionCategory)) {
    errors.push('Valid institution category is required');
  }
  if (!payload.contactPerson || String(payload.contactPerson).trim().length < 2) {
    errors.push('Management contact person is required');
  }
  if (!isValidIndianMobile(payload.mobile)) {
    errors.push('Valid 10-digit Indian mobile number is required');
  }
  if (payload.officialEmail && !isValidEmail(payload.officialEmail)) {
    errors.push('Invalid official email address');
  }
  if (payload.pinCode && !isValidPinCode(payload.pinCode)) {
    errors.push('Invalid 6-digit PIN code');
  }
  if (!payload.fundingPurpose || !INSTITUTIONAL_FUNDING_CATEGORIES.includes(payload.fundingPurpose)) {
    errors.push('Valid institutional funding purpose is required');
  }
  if (payload.estimatedFundingRequirement !== undefined && (isNaN(Number(payload.estimatedFundingRequirement)) || Number(payload.estimatedFundingRequirement) <= 0)) {
    errors.push('Estimated funding requirement must be a positive number');
  }
  if (payload.consentGiven !== true) {
    errors.push('Explicit affirmative consent is required');
  }

  for (const [k, v] of Object.entries(payload)) {
    if (typeof v === 'string' && hasFormulaInjection(v)) {
      errors.push(`Invalid leading character in field: ${k}`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export {
  BUILDER_FUNDING_CATEGORIES,
  BUILDER_LEAD_STAGES,
  INSTITUTIONAL_CATEGORIES,
  INSTITUTIONAL_FUNDING_CATEGORIES,
  INSTITUTIONAL_LEAD_STAGES,
  sanitizeForExport,
  hasFormulaInjection,
  isValidIndianMobile,
  isValidEmail,
  isValidPinCode,
  isLeadCaptureHeld,
  validateBuilderEnquiry,
  validateInstitutionalEnquiry
};
