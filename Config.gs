/**
 * DAP E-Clearance System — global configuration.
 * Runs entirely inside Google Workspace under the host account.
 */
const ECL = {
  HOST_EMAIL: 'comben@dap.edu.ph',
  SENDER_NAME: 'DAP E-Clearance System',
  // MC-2026-014 §III.A.3: copy-furnish on all correspondence. Suppressed while TEST_MODE is true.
  CLEARANCE_GROUP: 'clearance@dap.edu.ph',
  TEST_MODE: true,

  BRAND: {
    NAVY: '#1C2790',
    GOLD: '#CDAE2C',
    LOGO: 'https://i.imgur.com/jaEbfAR.png',
  },

  // Minimum characters required when an action needs a written explanation.
  MIN_DETAILS_LENGTH: 25,
};

/**
 * Every action a signatory can take in the Officer Portal.
 * `final: true` = once recorded, only an HRMDD admin action can reopen the row.
 */
const ACTIONS = {
  CLEARED: {
    label: 'Cleared', button: 'Cleared', color: '#1E7B34', final: true, result: 'CLEARED',
  },
  NOT_CLEARED: {
    label: 'Not Cleared', button: 'Not Cleared', color: '#B3261E', needsDetails: true, result: 'NOT_CLEARED',
    prompt: 'Accountability and action needed to settle it:',
  },
  EXTEND_OB: {
    label: 'On Official Business / Leave (extended to 7 working days)', button: 'On OB / Leave (+7 days)', color: '#5F6368',
  },
  NO_PENDING_CASE: {
    label: 'No pending administrative case', button: 'No Pending Case', color: '#1E7B34', final: true, result: 'CLEARED',
  },
  PENDING_ADMIN_CASE: {
    label: 'With pending administrative case', button: 'With Pending Admin Case', color: '#B3261E', needsDetails: true, result: 'NOT_CLEARED',
    prompt: 'Case reference no. and current status:',
  },
  ONGOING_INVESTIGATION: {
    label: 'With ongoing investigation (no formal charge yet)', button: 'Ongoing Investigation', color: '#B3261E', needsDetails: true, result: 'NOT_CLEARED',
    prompt: 'Matter under investigation and action needed, if any:',
  },
  CERTIFY: {
    label: 'Certified', button: 'Certify', color: '#1E7B34', final: true, result: 'CLEARED',
  },
  HOLD: {
    label: 'On Hold', button: 'Hold', color: '#B3261E', needsDetails: true, result: 'HOLD',
    prompt: 'Reason for hold and action needed before certification:',
  },
};

/** Which buttons each Part of CS Form No. 7 gets. */
const BUTTON_SETS = {
  II: ['CLEARED', 'NOT_CLEARED', 'EXTEND_OB'],
  III: ['CLEARED', 'NOT_CLEARED', 'EXTEND_OB'],
  IV: ['NO_PENDING_CASE', 'PENDING_ADMIN_CASE', 'ONGOING_INVESTIGATION'],
  V: ['CERTIFY', 'HOLD'],
};

/* ======================================================================== Phase 1 */

/** Original CS Form No. 7 Google Sheet. Copied once by setupSystem() into the template. */
const TEMPLATE_SOURCE_ID = '18c6WDzKDde3Ja8WZ0KfpvgcF1skEQ_eaEcWg1dc6SBs';
const FORM_SHEET = 'Clearance Form';

const FOLDERS = {
  ROOT: 'DAP E-Clearance System',
  TEMPLATE: 'Template',
  DOCS: 'Supporting Documents',
  LIVE: 'Live Clearance Forms',
  COMPLETED: 'Completed Clearances',
};

const PURPOSES = ['Transfer', 'Retirement', 'Resignation', 'Leave', 'Other Mode of Separation'];

/** Parts in processing order (Guide: "Processing … shall follow the order of number indicated"). */
const PART_ORDER = ['II', 'III', 'IV', 'V'];

/**
 * Every signatory row on CS Form No. 7.
 *  step  = display order only.
 *  after / afterParts = what the row waits for (routing). Parts II and III start together at filing;
 *          within Part II the Head of Office follows the Immediate Supervisor; Part IV waits for all of
 *          Parts II and III; Part V waits for Part IV.
 *  cells = where the name, check marks and signature notation go on the 'Clearance Form' sheet.
 *  source 'request' = name/email typed by RSP at intake; 'directory' = Officers sheet.
 */
const SIGNATORY_ROWS = [
  { rowId: 'II-SUP', part: 'II', step: 1, source: 'request', office: 'Immediate Supervisor', cells: { name: 'D22' } },
  { rowId: 'II-HEAD', part: 'II', step: 2, after: ['II-SUP'], source: 'request', office: 'Head of Office', cells: { name: 'J22' } },
  { rowId: 'III-1a', part: 'III', step: 3, source: 'directory', sheetRow: 27 },
  { rowId: 'III-1b', part: 'III', step: 3, source: 'directory', sheetRow: 28 },
  { rowId: 'III-1c', part: 'III', step: 3, source: 'directory', sheetRow: 29 },
  { rowId: 'III-2a', part: 'III', step: 3, source: 'directory', sheetRow: 31 },
  { rowId: 'III-2b', part: 'III', step: 3, source: 'directory', sheetRow: 32 },
  { rowId: 'III-3a', part: 'III', step: 3, source: 'directory', sheetRow: 34 },
  { rowId: 'III-3b', part: 'III', step: 3, source: 'directory', sheetRow: 35 },
  { rowId: 'III-3c', part: 'III', step: 3, source: 'directory', sheetRow: 36 },
  { rowId: 'III-4a', part: 'III', step: 3, source: 'directory', sheetRow: 38 },
  { rowId: 'IV-a', part: 'IV', step: 4, afterParts: ['II', 'III'], source: 'directory', sheetRow: 40 },
  { rowId: 'V-EVP', part: 'V', step: 5, afterParts: ['IV'], source: 'directory', cells: { name: 'A50', sign: 'A49' } },
];

/**
 * The Immediate Supervisor and the Head of Office (Part II) must attach the employee's turnover report
 * when they click Cleared.
 */
const TURNOVER_PARTS = ['II'];
function needsTurnover_(part, action) {
  return TURNOVER_PARTS.indexOf(part) >= 0 && action === 'CLEARED';
}

/** Row IDs a row must wait for before it is sent (see SIGNATORY_ROWS). */
function depsOf_(rowId) {
  const row = SIGNATORY_ROWS.find((r) => r.rowId === rowId);
  if (!row) return [];
  const fromParts = (row.afterParts || []).reduce((ids, part) =>
    ids.concat(SIGNATORY_ROWS.filter((r) => r.part === part).map((r) => r.rowId)), []);
  return (row.after || []).concat(fromParts);
}

/** Position of a row on the form (for sorting). */
function rowOrder_(rowId) {
  const i = SIGNATORY_ROWS.findIndex((r) => r.rowId === rowId);
  return i < 0 ? 99 : i;
}

/** MC-2026-014 §III.B.2: 3 working days, 7 if the officer is on official business/leave/travel. */
const DEADLINE = { NORMAL: 3, EXTENDED: 7 };
/** Parts where a lapsed deadline results in deemed clearance (§III.E). Applied in Phase 3. */
const DEEMED_PARTS = ['II', 'III'];

/**
 * The template is enlarged by this factor (column widths, row heights, fonts, header image) because
 * Google's PDF export only shrinks content to fit, never enlarges it. 1.7 fills an oficio page width.
 */
const FORM_SCALE = 1.7;
/** Pixel/point size on the scaled form. */
function fs_(n) {
  return Math.round(n * FORM_SCALE);
}

/** Stage highlight colours on the live form. */
const STAGE_COLORS = { DONE: '#E6F4EA', CURRENT: '#FFE699' };
