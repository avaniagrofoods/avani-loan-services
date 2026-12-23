const assert = require('assert');

function mockRes() {
  const res = { statusCode: 200, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (data) => { res.body = data; return res; };
  return res;
}

async function runTests() {
  const {
    validateBuilderEnquiry,
    validateInstitutionalEnquiry,
    isLeadCaptureHeld,
    sanitizeForExport
  } = await import('../../src/lib/buildersInstitutional.js');
  const { default: builderHandler } = await import('../../api/save-builder-lead.js');
  const { default: institutionalHandler } = await import('../../api/save-institutional-lead.js');
  let passed = 0;
  function check(name, fn) {
    fn();
    console.log(`✅ [PASS] ${name}`);
    passed++;
  }

  // --- BUILDER TESTS ---
  const validBuilder = {
    builderName: 'Synthetics Infra Pvt Ltd',
    contactPerson: 'Rajesh Sharma',
    mobile: '9876543210',
    email: 'rajesh@example.com',
    pinCode: '413512',
    fundingPurpose: 'CONSTRUCTION_FINANCE',
    fundingRequirement: 50000000,
    consentGiven: true
  };

  check('B01: Valid builder enquiry passes validation', () => {
    const r = validateBuilderEnquiry(validBuilder);
    assert.strictEqual(r.valid, true);
  });

  check('B02: Missing required builderName fails', () => {
    const r = validateBuilderEnquiry({ ...validBuilder, builderName: '' });
    assert.strictEqual(r.valid, false);
  });

  check('B03: Invalid mobile fails', () => {
    const r = validateBuilderEnquiry({ ...validBuilder, mobile: '12345' });
    assert.strictEqual(r.valid, false);
  });

  check('B04: Invalid email fails', () => {
    const r = validateBuilderEnquiry({ ...validBuilder, email: 'not-an-email' });
    assert.strictEqual(r.valid, false);
  });

  check('B05: Invalid funding amount fails', () => {
    const r = validateBuilderEnquiry({ ...validBuilder, fundingRequirement: -100 });
    assert.strictEqual(r.valid, false);
  });

  check('B06: Consent unchecked fails', () => {
    const r = validateBuilderEnquiry({ ...validBuilder, consentGiven: false });
    assert.strictEqual(r.valid, false);
  });

  check('B07: Formula injection rejected', () => {
    const r = validateBuilderEnquiry({ ...validBuilder, builderName: '=CMD|calc' });
    assert.strictEqual(r.valid, false);
  });

  // --- INSTITUTIONAL TESTS ---
  const validInst = {
    institutionName: 'Synthetics Public School',
    institutionCategory: 'SCHOOL',
    contactPerson: 'Dr. Meera Deshmukh',
    mobile: '9876543211',
    officialEmail: 'principal@example.edu.in',
    pinCode: '413512',
    fundingPurpose: 'SCHOOL_INFRASTRUCTURE_FINANCE',
    estimatedFundingRequirement: 25000000,
    consentGiven: true
  };

  check('I01: Valid institutional enquiry passes validation', () => {
    const r = validateInstitutionalEnquiry(validInst);
    assert.strictEqual(r.valid, true);
  });

  check('I02: Missing institutionName fails', () => {
    const r = validateInstitutionalEnquiry({ ...validInst, institutionName: '' });
    assert.strictEqual(r.valid, false);
  });

  check('I03: Invalid institutionCategory fails', () => {
    const r = validateInstitutionalEnquiry({ ...validInst, institutionCategory: 'UNKNOWN' });
    assert.strictEqual(r.valid, false);
  });

  check('I04: Consent unchecked fails', () => {
    const r = validateInstitutionalEnquiry({ ...validInst, consentGiven: false });
    assert.strictEqual(r.valid, false);
  });

  check('I05: Formula injection rejected', () => {
    const r = validateInstitutionalEnquiry({ ...validInst, institutionName: '+SUM(1,2)' });
    assert.strictEqual(r.valid, false);
  });

  // --- HOLD & HANDLER TESTS ---
  check('H01: Hold is fail-closed when missing or true', () => {
    assert.strictEqual(isLeadCaptureHeld(undefined), true);
    assert.strictEqual(isLeadCaptureHeld('true'), true);
    assert.strictEqual(isLeadCaptureHeld('invalid'), true);
    assert.strictEqual(isLeadCaptureHeld('false'), false);
  });

  const origHold = process.env.LEAD_CAPTURE_HOLD;
  delete process.env.LEAD_CAPTURE_HOLD;
  const resMissing = mockRes();
  await builderHandler({ method: 'POST', body: validBuilder, headers: {} }, resMissing);
  assert.strictEqual(resMissing.statusCode, 503);
  assert.strictEqual(resMissing.body.error, 'LEAD_CAPTURE_HOLD');
  console.log('✅ [PASS] H02: Builder handler fails closed (503) when LEAD_CAPTURE_HOLD is missing');
  passed++;

  const resInstMissing = mockRes();
  await institutionalHandler({ method: 'POST', body: validInst, headers: {} }, resInstMissing);
  assert.strictEqual(resInstMissing.statusCode, 503);
  assert.strictEqual(resInstMissing.body.error, 'LEAD_CAPTURE_HOLD');
  console.log('✅ [PASS] H03: Institutional handler fails closed (503) when LEAD_CAPTURE_HOLD is missing');
  passed++;

  process.env.LEAD_CAPTURE_HOLD = 'false';
  const origGsId = process.env.GOOGLE_SHEETS_ID;
  const origGsId2 = process.env.GOOGLE_SHEET_ID;
  delete process.env.GOOGLE_SHEETS_ID;
  delete process.env.GOOGLE_SHEET_ID;
  const resNoStore = mockRes();
  await builderHandler({ method: 'POST', body: validBuilder, headers: {} }, resNoStore);
  assert.strictEqual(resNoStore.statusCode, 503);
  assert.strictEqual(resNoStore.body.error, 'GOOGLE_SHEETS_NOT_CONFIGURED');
  console.log('✅ [PASS] H04: Builder handler returns 503 GOOGLE_SHEETS_NOT_CONFIGURED when Google Sheets is not configured');
  passed++;
  if (origGsId !== undefined) process.env.GOOGLE_SHEETS_ID = origGsId;
  if (origGsId2 !== undefined) process.env.GOOGLE_SHEET_ID = origGsId2;

  if (origHold !== undefined) process.env.LEAD_CAPTURE_HOLD = origHold;
  else delete process.env.LEAD_CAPTURE_HOLD;

  check('E01: sanitizeForExport neutralizes formula prefixes', () => {
    assert.strictEqual(sanitizeForExport('=1+1'), "'=1+1");
  });

  console.log(`\nALL ${passed}/${passed} PHASE 10A.2 BUILDERS & INSTITUTIONAL TESTS PASSED`);
}

runTests().catch(err => { console.error(err); process.exit(1); });
