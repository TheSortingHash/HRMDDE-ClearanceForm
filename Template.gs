/**
 * CS Form No. 7 template: one-time cleanup + named ranges, and helpers to fill a live copy.
 *
 * Layout is preserved: labels stay where they are and values are written after the label in the
 * same cell (underlined). Every field/signature cell gets a named range, so code finds cells by
 * name and keeps working if HRMDD later moves rows in the template.
 */

const BOX_EMPTY = '☐';
const BOX_TICKED = '☑';

/** Named ranges for intake fields. */
const FIELD_RANGES = {
  ECL_REF: 'H2:L2', // left of the QR code (top right)
  ECL_DATE_FILING: 'L8:N8',
  ECL_PURPOSE_TRANSFER: 'E12',
  ECL_PURPOSE_RETIREMENT: 'E13',
  ECL_PURPOSE_RESIGNATION: 'H12',
  ECL_PURPOSE_LEAVE: 'H13',
  ECL_PURPOSE_OTHER: 'J12',
  ECL_PURPOSE_OTHER_TEXT: 'K13',
  ECL_EFFECTIVITY: 'D14',
  ECL_OFFICE: 'A16',
  ECL_POSITION: 'A18',
  ECL_EMPLOYEE_NAME: 'J17:O17',
  ECL_II_STATEMENT: 'A21:O21',
  ECL_IV_PENDING_CASE: 'E41',
  ECL_IV_INVESTIGATION: 'E42',
  ECL_HDR_II: 'A20:O20',
  ECL_HDR_III: 'A24:O24',
  ECL_HDR_IV: 'A39:O39',
  ECL_HDR_V: 'A44:O44',
  ECL_STATEMENT: 'A3:D5', // system statement, top left
  ECL_QR_CAPTION: 'N5:O5', // under the final QR, top right
};

/** Labels kept in front of the value in label+value cells. */
const FIELD_LABELS = {
  ECL_REF: 'Ref. No.: ',
  ECL_PURPOSE_OTHER_TEXT: '  Please specify: ',
  ECL_EFFECTIVITY: 'Date of Effectivity: ',
  ECL_OFFICE: 'Office of Assignment: ',
  ECL_POSITION: 'Position/SG/Step: ', // no leading spaces: the value needs the room
};

/** "III-1a" -> "III_1A" (named ranges allow letters, digits, underscores only). */
function sigKey_(rowId) {
  return rowId.replace('-', '_').toUpperCase();
}

/** A1 cells for one signatory row: name, cleared, notCleared, sign. */
function signatoryCells_(row) {
  if (row.sheetRow) {
    const r = row.sheetRow;
    return { name: `L${r}:M${r}`, cleared: `I${r}`, notCleared: `J${r}:K${r}`, sign: `N${r}:O${r}` };
  }
  return { name: row.cells.name, sign: row.cells.sign || row.cells.name };
}

function buildTemplate_() {
  const folder = DriveApp.getFolderById(prop_('FOLDER_TEMPLATE'));
  const file = DriveApp.getFileById(TEMPLATE_SOURCE_ID).makeCopy('CS Form No. 7 — E-Clearance Template', folder);
  const ss = SpreadsheetApp.openById(file.getId());
  cleanupTemplate_(ss);
  setProp_('TEMPLATE_ID', ss.getId());
}

function cleanupTemplate_(ss) {
  const sh = ss.getSheetByName(FORM_SHEET);

  // Trim the grid to the form (A1:O53) and the instructions (A1:F34) so the PDF scales to the page width.
  // The originals are 26 columns x 1,000 rows, which made the exported form print at half size.
  trimSheet_(sh, 15, 53);
  const instr = ss.getSheetByName('Instructions');
  if (instr) trimSheet_(instr, 6, 34);

  // Row heights: room for the QR (rows 1–5), a visible Date of Filing (row 8, was 2 px), the employee
  // name + notation (row 17, was 12 px) and the EVP notation (row 49, was hidden).
  [1, 2, 3].forEach((r) => sh.setRowHeight(r, 24));
  sh.setRowHeight(8, 18);
  sh.setRowHeight(17, 34);
  sh.showRows(49);
  sh.setRowHeight(49, 20);

  // Remove the original drawn check boxes in Parts II–IV (they overlapped the ☐/☑ text).
  sh.getDrawings().forEach((d) => {
    const r = d.getContainerInfo().getAnchorRow();
    if (r >= 19 && r <= 43) d.remove();
  });
  sh.getImages().forEach((img) => {
    const r = img.getAnchorCell().getRow();
    if (r >= 19 && r <= 43) img.remove();
  });
  sh.getRange('D41:D42').setBorder(false, false, false, false, false, false);

  // Purpose: the Wingdings "£" check boxes render as pound signs in Sheets.
  sh.getRange('E12').setValue(`${BOX_EMPTY} Transfer`);
  sh.getRange('E13').setValue(`${BOX_EMPTY} Retirement`);
  sh.getRange('H12').setValue(`${BOX_EMPTY} Resignation`);
  sh.getRange('H13').setValue(`${BOX_EMPTY} Leave`);
  sh.getRange('J12').setValue(`${BOX_EMPTY} Other Mode of Separation:`);

  // Label-only cells (values are appended at fill time).
  Object.keys(FIELD_LABELS).forEach((k) => {
    if (k !== 'ECL_REF') sh.getRange(FIELD_RANGES[k]).setValue(FIELD_LABELS[k]);
  });

  // Header in three parts: system statement (top left) | title (centre) | final QR + caption (top right).
  // The title rows were merged across the whole width; they now span E:M, leaving A:D for the statement.
  ['A3:O3', 'A4:O4', 'A5:O5'].forEach((a) => sh.getRange(a).breakApart());
  sh.getRange('A3:A5').moveTo(sh.getRange('E3'));
  ['E3:M3', 'E4:M4', 'E5:M5'].forEach((a) => sh.getRange(a).merge());
  sh.getRange('E5').setVerticalAlignment('top');
  sh.setRowHeight(5, 68); // room for the caption under the QR
  sh.getRange('A3:D5').merge().setValue('').setWrap(true).setHorizontalAlignment('left').setVerticalAlignment('top')
    .setFontFamily('Arial').setFontSize(7).setFontStyle('italic').setFontWeight('normal').setFontColor(ECL.BRAND.NAVY);
  sh.getRange('N5:O5').merge().setValue('').setWrap(true).setHorizontalAlignment('center').setVerticalAlignment('bottom')
    .setFontFamily('Arial').setFontSize(7).setFontStyle('italic').setFontWeight('normal').setFontColor(ECL.BRAND.NAVY);

  // Reference number, top right (left of where the QR code goes).
  sh.getRange('H2:L2').merge().setHorizontalAlignment('right').setVerticalAlignment('top').setFontSize(9)
    .setFontFamily('Arial').setValue(FIELD_LABELS.ECL_REF);

  // Employee name line (underscores -> bottom border).
  sh.getRange('J17:O17').setValue('').setHorizontalAlignment('center').setVerticalAlignment('bottom')
    .setFontWeight('bold').setFontFamily('Arial').setWrap(true).setBorder(null, null, true, null, null, null);

  // Part II statement with real check boxes; signature lines become bordered name cells.
  sh.getRange('A21').setValue(
    `We hereby certify that this employee is ${BOX_EMPTY} cleared   ${BOX_EMPTY} not cleared   ` +
    'of work-related accountabilities from this Unit/Office/Dept.');
  sh.getRange('D22:H22').merge();
  [sh.getRange('D22:H22'), sh.getRange('J22:N22')].forEach((r) => r.setValue('')
    .setHorizontalAlignment('center').setVerticalAlignment('bottom').setFontWeight('bold')
    .setFontFamily('Arial').setBorder(null, null, true, null, null, null));

  // Part IV options.
  sh.getRange('E41').setValue(`${BOX_EMPTY} with pending administrative case`);
  sh.getRange('E42').setValue(`${BOX_EMPTY} with ongoing investigation (no formal charge yet)`);

  // Row 28's signature cell is the only one not merged in the original.
  sh.getRange('N28:O28').merge();

  // Part V notation line above the EVP name.
  sh.getRange('A49:O49').merge().setHorizontalAlignment('center').setVerticalAlignment('bottom').setFontSize(8);

  // Single-page output: the Instructions sheet is no longer exported.
  sh.getRange('N52').setValue('');

  // Enlarge everything so the exported PDF fills the page (export never scales up).
  scaleForm_(sh, FORM_SCALE);

  // Named ranges.
  Object.keys(FIELD_RANGES).forEach((name) => ss.setNamedRange(name, sh.getRange(FIELD_RANGES[name])));
  SIGNATORY_ROWS.forEach((row) => {
    const cells = signatoryCells_(row);
    Object.keys(cells).forEach((kind) => {
      ss.setNamedRange(`ECL_SIG_${sigKey_(row.rowId)}_${kind.toUpperCase()}`, sh.getRange(cells[kind]));
    });
  });
  SpreadsheetApp.flush();
}

/** Scales column widths, row heights, font sizes and over-grid images of the form by `k`. */
function scaleForm_(sh, k) {
  const cols = sh.getMaxColumns();
  const rows = sh.getMaxRows();
  for (let c = 1; c <= cols; c++) sh.setColumnWidth(c, Math.round(sh.getColumnWidth(c) * k));
  for (let r = 1; r <= rows; r++) {
    if (!sh.isRowHiddenByUser(r)) sh.setRowHeight(r, Math.round(sh.getRowHeight(r) * k));
  }
  const range = sh.getRange(1, 1, rows, cols);
  range.setFontSizes(range.getFontSizes().map((row) => row.map((v) => Math.round((Number(v) || 10) * k))));
  sh.getImages().forEach((img) => {
    img.setWidth(Math.round(img.getWidth() * k)).setHeight(Math.round(img.getHeight() * k))
      .setAnchorCellXOffset(Math.round(img.getAnchorCellXOffset() * k))
      .setAnchorCellYOffset(Math.round(img.getAnchorCellYOffset() * k));
  });
}

/** Deletes columns after `cols` and rows after `rows`. */
function trimSheet_(sh, cols, rows) {
  if (sh.getMaxColumns() > cols) sh.deleteColumns(cols + 1, sh.getMaxColumns() - cols);
  if (sh.getMaxRows() > rows) sh.deleteRows(rows + 1, sh.getMaxRows() - rows);
}

/* ------------------------------------------------------------------ fill helpers */

/** Top-left cell of a named range (writing to a whole merged range would fill every cell). */
function named_(ss, name) {
  const r = ss.getRangeByName(name);
  if (!r) throw new Error(`Template is missing named range ${name}. Run rebuildTemplate().`);
  return r.getCell(1, 1);
}

/** Writes "Label: VALUE" with the value bold + underlined, keeping the label's look. */
function setLabeled_(range, label, value, valueSize) {
  const text = label + (value || '');
  const b = SpreadsheetApp.newRichTextValue().setText(text);
  if (value) {
    const style = SpreadsheetApp.newTextStyle().setBold(true).setUnderline(true);
    if (valueSize) style.setFontSize(valueSize);
    b.setTextStyle(label.length, text.length, style.build());
  }
  range.setRichTextValue(b.build());
}

/** Ticks or clears the first box in a "☐ Label" cell. */
function setBox_(range, ticked) {
  range.setValue(String(range.getDisplayValue())
    .replace(/[☐☑]/, ticked ? BOX_TICKED : BOX_EMPTY));
}

function formatLongDate_(d) {
  return d ? Utilities.formatDate(d, 'Asia/Manila', 'MMMM d, yyyy') : '';
}

/** Fills a fresh copy of the template with the request and signatory names. */
function fillLiveForm_(ss, req, signatories) {
  setLabeled_(named_(ss, 'ECL_REF'), FIELD_LABELS.ECL_REF, req.ref);
  const statement = ss.getRangeByName('ECL_STATEMENT'); // missing on templates built before release-14
  if (statement) statement.getCell(1, 1).setValue(systemStatement_());
  named_(ss, 'ECL_DATE_FILING').setValue(formatLongDate_(req.dateOfFiling))
    .setHorizontalAlignment('center').setFontWeight('bold');
  // The employee's signature: the clearance can only be filed with their approved Notice of Separation.
  const nameCell = named_(ss, 'ECL_EMPLOYEE_NAME');
  setNameWithNotation_(nameCell, req.employeeName,
    `Initiated through approved Notice of Separation (on file) · ${formatLongDate_(req.dateOfFiling)}`);
  nameCell.setVerticalAlignment('bottom');
  nameCell.getSheet().setRowHeight(nameCell.getRow(), fs_(34));
  setLabeled_(named_(ss, 'ECL_EFFECTIVITY'), FIELD_LABELS.ECL_EFFECTIVITY, formatLongDate_(req.effectivity));
  setLabeled_(named_(ss, 'ECL_OFFICE'), FIELD_LABELS.ECL_OFFICE, req.office);
  // Position/SG/Step shares its row with the employee's signature box, so long values get a smaller font
  // instead of being cut off at the box's edge.
  setLabeled_(named_(ss, 'ECL_POSITION'), FIELD_LABELS.ECL_POSITION, req.position,
    String(req.position).length > 40 ? fs_(String(req.position).length > 52 ? 7 : 8) : null);

  const purposeRange = {
    Transfer: 'ECL_PURPOSE_TRANSFER', Retirement: 'ECL_PURPOSE_RETIREMENT',
    Resignation: 'ECL_PURPOSE_RESIGNATION', Leave: 'ECL_PURPOSE_LEAVE',
    'Other Mode of Separation': 'ECL_PURPOSE_OTHER',
  };
  Object.keys(purposeRange).forEach((p) => setBox_(named_(ss, purposeRange[p]), p === req.purpose));
  setLabeled_(named_(ss, 'ECL_PURPOSE_OTHER_TEXT'), FIELD_LABELS.ECL_PURPOSE_OTHER_TEXT,
    req.purpose === 'Other Mode of Separation' ? req.otherPurpose : '');

  signatories.forEach((s) => {
    const cell = named_(ss, `ECL_SIG_${sigKey_(s.rowId)}_NAME`);
    cell.setValue(s.title ? `${s.name}\n${s.title}` : s.name);
  });

  highlightStage_(ss, { II: 'CURRENT', III: 'CURRENT', IV: '', V: '' }); // Parts II and III start together
}

/** Top-left statement on every clearance form. */
function systemStatement_() {
  const key = ensureSigningKey_();
  return 'Generated through the DAP E-Clearance System. Every e-signature is verified by DAP Google sign-in, ' +
    'time-stamped, and sealed with SHA-256 hash chaining and an RSA-2048 digital signature' +
    (key ? ` (Key ID ${key.id})` : '') + '. Scan a signature\'s QR to verify it. No wet signature needed.';
}

/**
 * Colours Part headers: done = green, current = gold.
 * `states` is 'COMPLETED' (all green) or a map { II: 'DONE' | 'CURRENT' | '', … } (see partStates_).
 */
function highlightStage_(ss, states) {
  PART_ORDER.forEach((p) => {
    const st = states === 'COMPLETED' ? 'DONE' : (states && states[p]) || '';
    const bg = st === 'DONE' ? STAGE_COLORS.DONE : st === 'CURRENT' ? STAGE_COLORS.CURRENT : null;
    ss.getRangeByName('ECL_HDR_' + p).setBackground(bg);
  });
}
