// src/lib/googleSheetsLeadStore.js
// ESM bridge to single Google Sheets-only lead store (src/lib/googleSheetsLeadStore.cjs)
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const cjs = require('./googleSheetsLeadStore.cjs');

export const {
  SHEET_COLUMNS,
  FIELD_LIMITS,
  sanitizeSheetCell,
  normalizeIndianMobile,
  hashIdempotencyKey,
  parseRowFromUpdatedRange,
  validateAndNormalizeLead,
  createMemoryDedupStore,
  createGoogleSheetsLeadStore,
  defaultGoogleSheetsLeadStore
} = cjs;

export default defaultGoogleSheetsLeadStore;
