/**
 * Workflow engine: routing (Part II Supervisor → Part II Head → Part III in parallel → Part IV
 * → Part V), recording actions, writing notations on the live form, and HRMDD reopen.
 * Callers that change data hold the script lock.
 */
// Literal values (not SIG_STATUS.*): top-level code must not depend on another file's load order.
const DONE_STATUSES = ['CLEARED', 'DEEMED_CLEARED'];
const ACTIONABLE_STATUSES = ['SENT', 'NOT_CLEARED', 'HOLD'];

function isDone_(s) {
  return DONE_STATUSES.indexOf(s.Status) >= 0;
}

function getRequest_(ref) {
  const r = readObjects_('Requests').find((x) => x['Ref No'] === ref);
  if (!r) throw new Error(`Clearance ${ref} not found.`);
  return r;
}

function getSignatories_(ref) {
  return readObjects_('Signatories').filter((s) => s['Ref No'] === ref);
}

function fmtDateTime_(d) {
  return d instanceof Date ? Utilities.formatDate(d, TZ, 'd MMM yyyy, h:mm a') : '';
}

function fmtDate_(d) {
  return d instanceof Date ? Utilities.formatDate(d, TZ, 'd MMM yyyy') : '';
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ routing */

/**
 * Moves a clearance forward: emails every waiting signatory whose prerequisites are done (Parts II
 * and III run in parallel), updates the stage and highlight, or completes the request.
 */
function advance_(ref) {
  const req = getRequest_(ref);
  const sigs = getSignatories_(ref);
  const ss = SpreadsheetApp.openById(req['Live Form ID']);
  const open = sigs.filter((s) => !isDone_(s));

  if (!open.length) {
    updateRow_('Requests', req._row, { Status: 'SIGNED', Stage: 'COMPLETED', 'Completed At': new Date() });
    highlightStage_(ss, 'COMPLETED');
    audit_(ref, 'system', 'ALL_SIGNED', '');
    tryFinalize_(ref, 'system'); // PDF + QR + notice; on failure the employee is told HRMDD will issue it
    return;
  }

  const toSend = sigs.filter((s) => (s.Status === SIG_STATUS.WAITING || s.Status === SIG_STATUS.QUEUED) &&
    isCurrentStep_(s, sigs));
  const stage = currentStage_(sigs);
  if (req.Stage !== stage) updateRow_('Requests', req._row, { Stage: stage });
  highlightStage_(ss, partStates_(sigs));
  if (!toSend.length) return;

  const now = new Date();
  const due = addWorkingDays_(now, DEADLINE.NORMAL);
  toSend.forEach((s) => {
    updateRow_('Signatories', s._row, { Status: SIG_STATUS.SENT, 'Sent At': now, 'Due At': due });
    Object.assign(s, { Status: SIG_STATUS.SENT, 'Sent At': now, 'Due At': due });
  });
  notifyOfficers_(req, toSend, due);
  audit_(ref, 'system', 'SENT', toSend.map((s) => s['Row ID']).join(', '));
}

/* ------------------------------------------------------------------ actions */

/** Buttons the portal offers for a row in its current state. */
function availableActions_(sig) {
  const set = BUTTON_SETS[sig.Part] || [];
  if (sig.Status === SIG_STATUS.SENT) {
    return set.filter((a) => a !== 'EXTEND_OB' || !isTrue_(sig.Extended));
  }
  if (sig.Status === SIG_STATUS.NOT_CLEARED || sig.Status === SIG_STATUS.HOLD) {
    return set.filter((a) => a !== 'EXTEND_OB');
  }
  return [];
}

/** True when every row this row waits for is done (e.g. Part V waits for a reopened Part III row). */
function isCurrentStep_(sig, sigs) {
  return depsOf_(sig['Row ID']).every((id) => {
    const d = sigs.find((s) => s['Row ID'] === id);
    return !d || isDone_(d);
  });
}

/** Rows that (directly or indirectly) wait for `rowId`. */
function dependentsOf_(rowId) {
  const out = new Set();
  let frontier = [rowId];
  while (frontier.length) {
    const next = [];
    SIGNATORY_ROWS.forEach((r) => {
      if (!out.has(r.rowId) && frontier.some((f) => depsOf_(r.rowId).indexOf(f) >= 0)) {
        out.add(r.rowId);
        next.push(r.rowId);
      }
    });
    frontier = next;
  }
  return Array.from(out);
}

/** Parts with rows awaiting action now, e.g. "II+III" (stored in Requests → Stage). */
function currentStage_(sigs) {
  const parts = PART_ORDER.filter((p) => sigs.some((s) => s.Part === p && !isDone_(s) && isCurrentStep_(s, sigs)));
  return parts.length ? parts.join('+') : 'COMPLETED';
}

/** { II: 'DONE' | 'CURRENT' | '', … } for the live-form Part highlights. */
function partStates_(sigs) {
  const st = {};
  PART_ORDER.forEach((p) => {
    const rows = sigs.filter((s) => s.Part === p);
    if (rows.length && rows.every(isDone_)) st[p] = 'DONE';
    else if (rows.some((s) => !isDone_(s) && isCurrentStep_(s, sigs))) st[p] = 'CURRENT';
    else st[p] = '';
  });
  return st;
}

function isTrue_(v) {
  return v === true || String(v).toUpperCase() === 'TRUE';
}

function isAssigned_(sig, email) {
  const e = String(email || '').toLowerCase();
  return !!e && (String(sig['Officer Email']).toLowerCase() === e ||
    String(sig['Alternate Email']).toLowerCase() === e);
}

/** Records an officer's action from the portal. Returns a confirmation message. */
function applyAction_(user, ref, rowId, action, details, file) {
  return withLock_(() => {
    const def = ACTIONS[action];
    if (!def) throw new Error('Unknown action.');
    const req = getRequest_(ref);
    if (req.Status !== 'IN_PROGRESS') throw new Error(`Clearance ${ref} is no longer in progress.`);
    const sigs = getSignatories_(ref);
    const sig = sigs.find((s) => s['Row ID'] === rowId);
    if (!sig) throw new Error('Row not found.');
    if (!isAssigned_(sig, user)) throw new Error('This row is assigned to a different officer.');
    if (sig.Status === SIG_STATUS.WAITING || !isCurrentStep_(sig, sigs)) {
      throw new Error('This row is not yet due for your action: an earlier Part of the clearance is still open.');
    }
    if (sig.Status === SIG_STATUS.SENT && DEEMED_PARTS.indexOf(sig.Part) >= 0 &&
      sig['Due At'] instanceof Date && new Date() > sig['Due At']) {
      // The deadline has passed: the row locks and deemed clearance applies now (§III.E), for fairness.
      applyDeemedClearance_(req, sigs, new Date());
      throw new Error(`The deadline for this row (${fmtDate_(sig['Due At'])}) has passed, so the employee has been ` +
        'deemed cleared by your office (MC-2026-014 §III.E). If there is an outstanding accountability, please inform HRMDD.');
    }
    if (isDone_(sig)) {
      throw new Error(`This row was already recorded (${sig.Status}) on ${fmtDateTime_(sig['Action At'])}. Only HRMDD can reopen it.`);
    }
    if (availableActions_(sig).indexOf(action) < 0) throw new Error(`"${def.label}" is not available for this row.`);

    if (action === 'EXTEND_OB') {
      const due = addWorkingDays_(sig['Sent At'], DEADLINE.EXTENDED);
      updateRow_('Signatories', sig._row, { Extended: true, 'Due At': due });
      audit_(ref, user, 'EXTEND_OB', `${rowId} due ${fmtDate_(due)}`);
      return `Deadline extended to ${fmtDate_(due)} (7 working days).`;
    }

    const text = String(details || '').trim();
    if (def.needsDetails && text.length < ECL.MIN_DETAILS_LENGTH) {
      throw new Error(`Please give specific details (at least ${ECL.MIN_DETAILS_LENGTH} characters): the item and the action the employee must take.`);
    }

    // Part II (Supervisor / Head of Office): the turnover report is required to clear.
    let attachmentUrl = '';
    let attachmentHash = '';
    if (needsTurnover_(sig.Part, action)) {
      const errs = [];
      const upload = uploadOrNull_(file, 'Turnover report', errs);
      if (errs.length) throw new Error(errs.join(' '));
      if (!upload) throw new Error('Please attach the employee\'s turnover report before clearing.');
      attachmentUrl = saveTurnoverReport_(req, sig, upload);
      attachmentHash = sha256Hex_(Utilities.base64Decode(upload.data));
    }

    const now = new Date();
    const isAlt = String(sig['Officer Email']).toLowerCase() !== user;
    const signer = isAlt ? `${sig['Alternate Name'] || user} (alternate)` : sig['Officer Name'];
    // Sealed ledger record (hash chain + DAP signing key); its code goes on the form and in the QR.
    const rec = recordSignature_(req, sig, {
      type: 'SIGNATURE', action, result: def.result, executedBy: user, signer, at: now,
      details: def.needsDetails ? text : '', attachmentHash,
    });
    const changes = {
      Status: def.result, Action: action, 'Action At': now, 'Acted By': user,
      Details: def.needsDetails ? text : '',
      Notation: def.result === SIG_STATUS.CLEARED ? `Electronically signed by ${signer} · ${fmtDateTime_(now)} · Sig. ${rec.Code}` : '',
      'Signature Seq': rec.Seq, 'Signature Code': rec.Code,
    };
    if (attachmentUrl) changes['Attachment URL'] = attachmentUrl;
    updateRow_('Signatories', sig._row, changes);
    Object.assign(sig, changes);

    renderSignatory_(SpreadsheetApp.openById(req['Live Form ID']), sig, sigs);
    audit_(ref, user, action, { row: rowId, details: changes.Details });

    if (def.result === SIG_STATUS.CLEARED) notifySigned_(req, sig, def);
    else if (def.result === SIG_STATUS.NOT_CLEARED) notifyAccountability_(req, sig, def, user);
    else if (def.result === SIG_STATUS.HOLD) notifyHold_(req, sig, user);

    if (def.result === SIG_STATUS.CLEARED) advance_(ref);
    return `${def.label} recorded for ${sig.Office}.`;
  });
}

/** HRMDD admin: returns a row to the officer for action again. */
function adminReopen_(admin, ref, rowId, reason) {
  return withLock_(() => {
    const why = String(reason || '').trim();
    if (why.length < 10) throw new Error('Please state the reason for reopening (at least 10 characters).');
    const req = getRequest_(ref);
    if (req.Status === 'COMPLETED') throw new Error('This clearance is completed and its PDF has been issued.');
    const sigs = getSignatories_(ref);
    const sig = sigs.find((s) => s['Row ID'] === rowId);
    if (!sig) throw new Error('Row not found.');
    if ([SIG_STATUS.CLEARED, SIG_STATUS.DEEMED_CLEARED, SIG_STATUS.NOT_CLEARED, SIG_STATUS.HOLD].indexOf(sig.Status) < 0) {
      throw new Error('Only rows that have been acted on can be reopened.');
    }

    const now = new Date();
    const due = addWorkingDays_(now, DEADLINE.NORMAL);
    recordSignature_(req, sig, {
      type: 'REOPENED', action: 'REOPEN', result: 'REOPENED', executedBy: admin, signer: 'HRMDD', at: now,
      details: why, supersedes: sig['Signature Seq'] || '',
    });
    const changes = {
      Status: SIG_STATUS.SENT, Action: '', 'Action At': '', 'Acted By': '', Details: '', Notation: '',
      'Sent At': now, 'Due At': due, Extended: false, 'Signature Seq': '', 'Signature Code': '',
    };
    updateRow_('Signatories', sig._row, changes);
    Object.assign(sig, changes);

    // Rows that wait for this one and were sent but not acted on go back to waiting.
    const later = dependentsOf_(rowId);
    sigs.filter((s) => later.indexOf(s['Row ID']) >= 0 && s.Status === SIG_STATUS.SENT).forEach((s) => {
      updateRow_('Signatories', s._row, { Status: SIG_STATUS.WAITING, 'Sent At': '', 'Due At': '' });
      s.Status = SIG_STATUS.WAITING;
    });
    updateRow_('Requests', req._row, { Status: 'IN_PROGRESS', Stage: currentStage_(sigs), 'Completed At': '' });

    const ss = SpreadsheetApp.openById(req['Live Form ID']);
    renderSignatory_(ss, sig, sigs);
    highlightStage_(ss, partStates_(sigs));
    audit_(ref, admin, 'REOPEN', { row: rowId, reason: why });

    notifyOfficers_(req, [sig], due, { reopenReason: why });
    notifyReopened_(req, sig, why);
    return `${sig.Office} reopened and sent back to ${sig['Officer Name']}.`;
  });
}

/* ------------------------------------------------------------------ live form rendering */

/** Signature QR size and the height of a signed row, in unscaled template pixels (× FORM_SCALE on the sheet). */
const SIG_QR_PX = 72;
const SIG_ROW_PX = 78;

/** Writes one signatory's current state (ticks, notation, signature QR) onto the live form. */
function renderSignatory_(ss, sig, allSigs) {
  const key = sigKey_(sig['Row ID']);
  const cleared = isDone_(sig);
  const notCleared = sig.Status === SIG_STATUS.NOT_CLEARED;

  if (sig.Part === 'II') {
    const cell = named_(ss, `ECL_SIG_${key}_NAME`);
    setNameWithNotation_(cell, sig['Officer Name'], formNotation_(sig));
    const part2 = allSigs.filter((s) => s.Part === 'II');
    if (part2.some((s) => s.Notation)) cell.getSheet().setRowHeight(cell.getRow(), fs_(SIG_ROW_PX));
    setPartIIStatement_(ss, part2.every(isDone_), part2.some((s) => s.Status === SIG_STATUS.NOT_CLEARED));
    placeSignatureQr_(ss, sig);
    return;
  }

  if (sig.Part === 'V') {
    const cell = named_(ss, `ECL_SIG_${key}_SIGN`);
    cell.setValue(sig.Notation || '').setFontFamily('Arial').setFontSize(fs_(8)).setFontStyle('italic')
      .setFontColor(ECL.BRAND.NAVY).setHorizontalAlignment('center').setVerticalAlignment('bottom');
    const sheet = cell.getSheet();
    sheet.showRows(cell.getRow());
    sheet.setRowHeight(cell.getRow(), fs_(20));
    placeSignatureQr_(ss, sig);
    return;
  }

  named_(ss, `ECL_SIG_${key}_CLEARED`).setValue(cleared ? '✔' : '').setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  if (sig.Part === 'III') {
    named_(ss, `ECL_SIG_${key}_NOTCLEARED`).setValue(notCleared ? '✔' : '').setHorizontalAlignment('center')
      .setVerticalAlignment('middle');
  } else if (sig.Part === 'IV') {
    setBox_(named_(ss, 'ECL_IV_PENDING_CASE'), notCleared && sig.Action === 'PENDING_ADMIN_CASE');
    setBox_(named_(ss, 'ECL_IV_INVESTIGATION'), notCleared && sig.Action === 'ONGOING_INVESTIGATION');
  }
  // Parts III–IV: the e-signature note goes under the officer's name; the Signature column holds the QR.
  const name = named_(ss, `ECL_SIG_${key}_NAME`);
  const note = formNotation_(sig).replace(`Electronically signed by ${sig['Officer Name']} ·`, 'Electronically signed ·');
  setNameWithNotation_(name, sig['Officer Name'], note, false);
  name.setHorizontalAlignment('center').setVerticalAlignment('middle');
  named_(ss, `ECL_SIG_${key}_SIGN`).setValue('');
  if (sig.Notation) name.getSheet().setRowHeight(name.getRow(), fs_(SIG_ROW_PX)); // room for the QR
  placeSignatureQr_(ss, sig);
}

/** Notation as printed on the form: the signature code on its own line, so it never wraps mid-code. */
function formNotation_(sig) {
  return String(sig.Notation || '').replace(' · Sig. ', '\nSig. ');
}

/**
 * Small QR beside a signature, linking to that signature's verification page (?s=&k=).
 * Removed again when the row is reopened. Needs Settings → VERIFY_URL.
 *   Part II:  in the blank space left of the signature line (Supervisor: columns A–C; Head: column I).
 *   Part III–IV: centred in the Signature column (N:O).
 *   Part V:  right of the EVP's notation and name (column N, rows 49–50).
 */
function placeSignatureQr_(ss, sig) {
  const sheet = ss.getSheetByName(FORM_SHEET);
  const title = 'ECL_SIGQR_' + sigKey_(sig['Row ID']);
  sheet.getImages().forEach((img) => { if (img.getAltTextTitle() === title) img.remove(); });
  const url = sig.Notation ? signatureQrUrl_(sig['Signature Seq'], sig['Signature Code']) : '';
  if (!url) return;

  const size = fs_(SIG_QR_PX);
  const key = sigKey_(sig['Row ID']);
  const widthOf = (col, n) => { let w = 0; for (let c = col; c < col + n; c++) w += sheet.getColumnWidth(c); return w; };
  let col;
  let row;
  let boxW;
  let boxH;
  if (sig.Part === 'II') {
    const cell = ss.getRangeByName(`ECL_SIG_${key}_NAME`);
    row = cell.getRow();
    if (sig['Row ID'] === 'II-SUP') { col = 1; boxW = widthOf(1, cell.getColumn() - 1); } // columns before the line
    else { col = cell.getColumn() - 1; boxW = widthOf(col, 1); }
    boxH = sheet.getRowHeight(row);
  } else if (sig.Part === 'V') {
    const sign = ss.getRangeByName('ECL_SIG_V_EVP_SIGN');
    row = sign.getRow();
    col = 14; // N
    boxW = widthOf(14, 2);
    boxH = sheet.getRowHeight(row) + sheet.getRowHeight(row + 1);
  } else {
    const sign = ss.getRangeByName(`ECL_SIG_${key}_SIGN`);
    row = sign.getRow();
    col = sign.getColumn();
    boxW = widthOf(col, sign.getNumColumns());
    boxH = sheet.getRowHeight(row);
  }
  const x = Math.max(0, Math.round((boxW - size) / 2));
  const y = Math.max(0, Math.round((boxH - size) / 2));
  sheet.insertImage(qrPngBlob_(url, 6, 2), col, row, x, y).setWidth(size).setHeight(size)
    .setAltTextTitle(title).setAltTextDescription(`Scan to verify signature ${sig['Signature Code']}`);
}

/** Name cell: name (bold unless boldName is false), plus a small italic notation line once signed. */
function setNameWithNotation_(cell, name, notation, boldName) {
  const text = notation ? `${name}\n${notation}` : String(name);
  const b = SpreadsheetApp.newRichTextValue().setText(text)
    .setTextStyle(0, String(name).length, SpreadsheetApp.newTextStyle().setBold(boldName !== false).build());
  if (notation) {
    b.setTextStyle(String(name).length + 1, text.length, SpreadsheetApp.newTextStyle()
      .setBold(false).setItalic(true).setFontSize(fs_(7)).setForegroundColor(ECL.BRAND.NAVY).build());
  }
  cell.setRichTextValue(b.build()).setWrap(true);
}

function setPartIIStatement_(ss, cleared, notCleared) {
  named_(ss, 'ECL_II_STATEMENT').setValue(
    `We hereby certify that this employee is ${cleared ? BOX_TICKED : BOX_EMPTY} cleared   ` +
    `${notCleared ? BOX_TICKED : BOX_EMPTY} not cleared   ` +
    'of work-related accountabilities from this Unit/Office/Dept.');
}
