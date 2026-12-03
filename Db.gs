/**
 * Master database ("DAP E-Clearance DB" spreadsheet) — schema and helpers.
 * Each sheet is a table: row 1 = headers, one record per row.
 */
const DB_SCHEMA = {
  Settings: ['Key', 'Value', 'Notes'],
  Requests: ['Ref No', 'Status', 'Stage', 'Filed At', 'Filed By', 'HRIS Number', 'Employee Name (HRIS)', 'Personal Email',
    'Position/SG/Step', 'Office of Assignment', 'Date of Filing', 'Date of Effectivity', 'Purpose',
    'Other Purpose', 'Supervisor Name', 'Supervisor Email', 'Head Name', 'Head Email',
    'Live Form ID', 'Live Form URL', 'PDF URL', 'Completed At', 'Notes',
    'Update Thread ID', 'Update Message ID', 'Final Reminder At', 'PDF ID', 'Verify Code', 'Finalized At',
    'Revoked At', 'Revoke Reason', 'Documents Folder URL', 'Notice of Separation URL', 'CS Form 10 URL', 'PDF SHA-256'],
  Signatories: ['Ref No', 'Row ID', 'Part', 'Step', 'Office', 'Officer Name', 'Officer Email',
    'Alternate Name', 'Alternate Email', 'Status', 'Sent At', 'Due At', 'Extended', 'Action',
    'Action At', 'Acted By', 'Details', 'Notation', 'Last Reminder At', 'Attachment URL', 'Signature Seq', 'Signature Code'],
  Officers: ['Row ID', 'Part', 'Group', 'Office / Unit', 'Officer Name', 'Officer Title', 'Officer Email',
    'Alternate Name', 'Alternate Email', 'Active'],
  // Employee directory for intake autofill (same layout as the E-Payment Hub Payee_Database).
  Employees: ['HRIS Number', 'Employee Name (HRIS)', 'DAP Email', 'Position', 'Office', 'Active'],
  // Demo mode: participants' emails per clearing office (used while Settings → DEMO_MODE is TRUE).
  Demo: ['Row ID', 'Part', 'Office / Unit', 'Officer Name (shown on form)', 'Demo Email', 'Demo Alternate Email', 'Participant / Notes'],
  Holidays: ['Date', 'Name', 'Type'],
  AuditLog: ['Timestamp', 'Ref No', 'Actor', 'Event', 'Details'],
  // Signature ledger (Ledger.gs). Stored as plain text so values are read back exactly as they were sealed.
  Ledger: ['Seq', 'Type', 'Ref No', 'Row ID', 'Part', 'Office', 'Employee', 'Officer of Record', 'Officer Email',
    'Executed By', 'Signer', 'Action', 'Result', 'Signed At', 'Signed At (ms)', 'Details SHA-256', 'Attachment SHA-256',
    'Supersedes', 'Key ID', 'Prev Hash', 'Hash', 'Code', 'Signature'],
  LedgerAnchors: ['Sent At', 'Up to Seq', 'Fingerprint', 'Recipient', 'Chain Check'],
  SigningKeys: ['Key ID', 'Public Key (PEM)', 'Created At', 'Retired At'],
};

/** Tables whose cells are plain text. */
const TEXT_TABLES = ['Ledger', 'SigningKeys'];

/** Bump when DB_SCHEMA or seeded Settings change: the DB is upgraded automatically on next use. */
const SCHEMA_VERSION = '2026-12-ledger';

/** Signatory statuses. WAITING = an earlier step is not done yet; SENT = emailed, awaiting action. */
const SIG_STATUS = {
  WAITING: 'WAITING', QUEUED: 'QUEUED', SENT: 'SENT', CLEARED: 'CLEARED',
  NOT_CLEARED: 'NOT_CLEARED', DEEMED_CLEARED: 'DEEMED_CLEARED', HOLD: 'HOLD',
};

function prop_(key) {
  return PropertiesService.getScriptProperties().getProperty(key);
}

function setProp_(key, value) {
  PropertiesService.getScriptProperties().setProperty(key, value);
}

function db_() {
  const id = prop_('DB_ID');
  if (!id) throw new Error('System not set up yet. Run setupSystem() first.');
  const ss = SpreadsheetApp.openById(id);
  if (!db_.checked) {
    db_.checked = true; // once per execution
    if (prop_('SCHEMA_VERSION') !== SCHEMA_VERSION) {
      ensureTables_(ss);
      setProp_('SCHEMA_VERSION', SCHEMA_VERSION);
    }
  }
  return ss;
}

function table_(name) {
  const sh = db_().getSheetByName(name);
  if (!sh) throw new Error(`DB sheet "${name}" is missing.`);
  return sh;
}

/** Reads a table into objects keyed by header. Each object also gets _row (sheet row number). */
function readObjects_(name) {
  const sh = table_(name);
  const values = sh.getDataRange().getValues();
  const headers = values.shift();
  return values.map((r, i) => {
    const o = { _row: i + 2 };
    headers.forEach((h, j) => (o[h] = r[j]));
    return o;
  }).filter((o) => headers.some((h) => o[h] !== '' && o[h] !== null));
}

/** Appends objects to a table, matching keys to headers. */
function appendObjects_(name, objects) {
  if (!objects.length) return;
  const sh = table_(name);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const rows = objects.map((o) => headers.map((h) => (o[h] === undefined ? '' : o[h])));
  const start = sh.getLastRow() + 1;
  if (sh.getMaxRows && start + rows.length - 1 > sh.getMaxRows()) {
    sh.insertRowsAfter(sh.getMaxRows(), start + rows.length - 1 - sh.getMaxRows() + 100); // keeps formats
  }
  sh.getRange(start, 1, rows.length, headers.length).setValues(rows);
}

/** Writes selected fields of one record (row number from readObjects_ `_row`). */
function updateRow_(name, rowNum, changes) {
  const sh = table_(name);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  Object.keys(changes).forEach((k) => {
    const col = headers.indexOf(k);
    if (col < 0) throw new Error(`Column "${k}" not found in ${name}.`);
    sh.getRange(rowNum, col + 1).setValue(changes[k] === undefined ? '' : changes[k]);
  });
}

/** Settings sheet lookup. */
function setting_(key) {
  const row = readObjects_('Settings').find((r) => r.Key === key);
  return row ? String(row.Value) : '';
}

function settingList_(key) {
  return setting_(key).split(/[,\s;]+/).map((s) => s.trim().toLowerCase()).filter(String);
}

function audit_(ref, actor, event, details) {
  appendObjects_('AuditLog', [{
    Timestamp: new Date(), 'Ref No': ref || '', Actor: actor || '', Event: event,
    Details: typeof details === 'string' ? details : JSON.stringify(details || ''),
  }]);
}

/** Next reference number, e.g. ECL-2026-0001 (sequence resets each year). */
function nextRef_() {
  const year = Utilities.formatDate(new Date(), 'Asia/Manila', 'yyyy');
  const key = 'SEQ_' + year;
  const n = Number(prop_(key) || 0) + 1;
  setProp_(key, String(n));
  return `ECL-${year}-${('000' + n).slice(-4)}`;
}
