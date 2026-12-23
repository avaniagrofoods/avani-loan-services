// src/utils/googleSheets.cjs
// ─────────────────────────────────────────────────────────────────
// Server-side Google Sheets API v4 append helper (no hardcoded IDs,
// no credentials written to disk).
// ─────────────────────────────────────────────────────────────────

async function appendRowToGoogleSheet(row) {
  const rawCredentials = String(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
  const spreadsheetId = String(process.env.GOOGLE_SHEETS_ID || process.env.GOOGLE_SHEET_ID || '').trim();
  const range = String(process.env.GOOGLE_SHEETS_RANGE || 'Sheet1!A:J').trim();

  if (!rawCredentials || !spreadsheetId) {
    return { ok: false, error: 'GOOGLE_SHEETS_NOT_CONFIGURED' };
  }

  let credentials;
  try {
    credentials = JSON.parse(rawCredentials);
  } catch {
    return { ok: false, error: 'GOOGLE_SHEETS_AUTH_FAILED' };
  }

  try {
    const { google } = require('googleapis');
    const auth = new google.auth.GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/spreadsheets']
    });
    const client = await auth.getClient();
    const sheets = google.sheets({ version: 'v4', auth: client });
    const sanitize = (v) => {
      const s = String(v ?? '').trim();
      return /^[\s]*[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    };
    const values = [[
      sanitize(row.timestamp || new Date().toISOString()),
      sanitize(row.name || ''),
      sanitize(row.phone || ''),
      sanitize(row.email || ''),
      sanitize(row.loanType || ''),
      sanitize(row.amount || ''),
      sanitize(row.city || ''),
      sanitize(row.source || ''),
      sanitize(row.status || ''),
      sanitize(row.aiCallId || '')
    ]];
    const resp = await sheets.spreadsheets.values.append({
      spreadsheetId,
      range,
      valueInputOption: 'RAW',
      insertDataOption: 'INSERT_ROWS',
      requestBody: { values }
    });
    const updatedRange = resp?.data?.updates?.updatedRange || '';
    const m = updatedRange.match(/![A-Z]+(\d+)/i);
    return { ok: Boolean(m), rowNumber: m ? Number(m[1]) : null };
  } catch {
    return { ok: false, error: 'GOOGLE_SHEETS_UNAVAILABLE' };
  }
}

module.exports = { appendRowToGoogleSheet };
