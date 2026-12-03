/**
 * Phase 4 — final electronic clearance: QR code, PDF export, filing, sharing and notice.
 *
 * Runs automatically when the last signatory (Part V) certifies. If it fails, the request stays
 * SIGNED ("All signed · PDF pending") and an HRMDD admin can retry from the dashboard.
 *
 * The QR code is generated inside the script (QrCode.gs); no external service is used.
 *
 * QR target:
 *  - Settings → VERIFY_URL set (public "Anyone" deployment): the QR opens the verification page.
 *  - VERIFY_URL blank: the QR opens the PDF itself (a placeholder file is created first so its link
 *    is known, then its content is replaced with the exported PDF).
 */

/** On-sheet QR size: fits rows 1–5 of the scaled template, inside the right border. (A function, not a
 * top-level constant: Apps Script may load this file before Config.gs.) */
function qrSizePx_() {
  return fs_(120);
}

function finalizeClearance_(ref, actor) {
  const req = getRequest_(ref);
  if (req.Status !== 'SIGNED') throw new Error(`${ref} is ${req.Status}; only fully signed clearances can be finalized.`);

  const ss = SpreadsheetApp.openById(req['Live Form ID']);
  const sheet = ss.getSheetByName(FORM_SHEET);
  const completed = DriveApp.getFolderById(prop_('FOLDER_COMPLETED'));
  const pdfName = `${ref} — ${req['Employee Name (HRIS)']} — CS Form No. 7 (E-Clearance).pdf`;
  const code = verifyCode_(ref);
  const verifyBase = setting_('VERIFY_URL');

  // 1. Decide the QR target. Without a public verification page, point at the PDF itself.
  let pdfFile = null;
  let qrTarget;
  if (verifyBase) {
    qrTarget = `${verifyBase}?v=${encodeURIComponent(ref)}&k=${code}`; // short link = smaller QR
  } else {
    pdfFile = completed.createFile(Utilities.newBlob(' ', 'application/pdf', pdfName)); // placeholder
    qrTarget = pdfFile.getUrl();
  }

  let pdf;
  try {
    // 2. QR code at the top right (replaces any earlier one).
    sheet.getImages().forEach((img) => { if (img.getAltTextTitle() === 'ECL_QR') img.remove(); });
    // Anchored in column M, offset so the QR's right edge sits just inside column O (M+N+O = 273 px).
    const mno = sheet.getColumnWidth(13) + sheet.getColumnWidth(14) + sheet.getColumnWidth(15);
    const qr = sheet.insertImage(qrPngBlob_(qrTarget), 13, 1, Math.max(0, mno - qrSizePx_() - fs_(4)), fs_(2));
    qr.setWidth(qrSizePx_()).setHeight(qrSizePx_()).setAltTextTitle('ECL_QR')
      .setAltTextDescription(`Scan to verify ${ref}`);
    const caption = ss.getRangeByName('ECL_QR_CAPTION'); // missing on templates built before release-14
    if (caption) {
      caption.getCell(1, 1).setValue(verifyBase ? 'Scan to verify this clearance and view the original file online.'
        : 'Scan to view the original file online.');
    }
    highlightStage_(ss, 'COMPLETED');
    SpreadsheetApp.flush();

    // 3. Export to PDF and file it.
    pdf = exportPdf_(ss.getId(), pdfName);
    if (pdfFile) {
      Drive.Files.update({ name: pdfName, mimeType: 'application/pdf' }, pdfFile.getId(), pdf, { supportsAllDrives: true });
    } else {
      pdfFile = completed.createFile(pdf);
    }
    pdfFile.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    DriveApp.getFileById(req['Live Form ID']).moveTo(completed);
  } catch (err) {
    if (!verifyBase && pdfFile) pdfFile.setTrashed(true); // remove the empty placeholder before a retry
    throw err;
  }

  // 4. Record (ledger: the PDF's SHA-256) and notify.
  const now = new Date();
  const pdfHash = sha256Hex_(pdf.getBytes());
  recordLedger_({
    type: 'ISSUED', req, action: 'ISSUE_PDF', result: 'COMPLETED', executedBy: actor || 'system',
    signer: 'DAP E-Clearance System', at: now, attachmentHash: pdfHash,
  });
  updateRow_('Requests', req._row, {
    Status: 'COMPLETED', Stage: 'COMPLETED', 'PDF URL': pdfFile.getUrl(), 'PDF ID': pdfFile.getId(),
    'Verify Code': code, 'Finalized At': now, 'PDF SHA-256': pdfHash,
  });
  Object.assign(req, { Status: 'COMPLETED', 'PDF URL': pdfFile.getUrl(), 'PDF ID': pdfFile.getId(), 'Verify Code': code });
  audit_(ref, actor || 'system', 'FINALIZED', { pdf: pdfFile.getUrl(), qr: verifyBase ? 'verification page' : 'PDF link' });
  notifyFinalized_(req, pdf, verifyBase ? qrTarget : '');
  return pdfFile.getUrl();
}

/**
 * Paper sizes for Settings → PDF_PAPER_SIZE, as Google Sheets export size codes.
 * Oficio (long bond, 8.5" × 13") is Google's "Folio".
 */
const PAPER_SIZES = { oficio: 5, folio: 5, long: 5, legal: 2, a4: 7, letter: 0 };

/** Exports the Clearance Form sheet (page 1 only) as a PDF. Paper size from Settings → PDF_PAPER_SIZE. */
function exportPdf_(spreadsheetId, name) {
  const key = String(setting_('PDF_PAPER_SIZE') || 'oficio').trim().toLowerCase();
  if (!(key in PAPER_SIZES)) throw new Error(`Unknown PDF_PAPER_SIZE "${key}". Use oficio, legal or A4.`);
  const params = {
    // gid = the Clearance Form sheet only (one page); scale 4 = fit to page (shrinks only if needed).
    gid: SpreadsheetApp.openById(spreadsheetId).getSheetByName(FORM_SHEET).getSheetId(),
    format: 'pdf', size: PAPER_SIZES[key], portrait: 'true', scale: '4', gridlines: 'false', printtitle: 'false',
    sheetnames: 'false', pagenum: 'UNDEFINED', fzr: 'false', horizontal_alignment: 'CENTER',
    top_margin: '0.4', bottom_margin: '0.4', left_margin: '0.4', right_margin: '0.4',
  };
  const qs = Object.keys(params).map((k) => `${k}=${encodeURIComponent(params[k])}`).join('&');
  const res = UrlFetchApp.fetch(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/export?${qs}`, {
    headers: { Authorization: `Bearer ${ScriptApp.getOAuthToken()}` }, muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new Error(`PDF export failed (HTTP ${res.getResponseCode()}).`);
  return res.getBlob().setName(name).setContentType('application/pdf');
}

/** Runs after the last signature; failures leave the request SIGNED for an admin retry. */
function tryFinalize_(ref, actor) {
  try {
    return finalizeClearance_(ref, actor);
  } catch (err) {
    console.error(`Finalize ${ref}: ${err.stack || err}`);
    audit_(ref, actor || 'system', 'FINALIZE_FAILED', String(err.message || err));
    notifyCompleted_(getRequest_(ref));
    return '';
  }
}

/** HRMDD admin: marks a completed clearance as revoked (the verification page then shows REVOKED). */
function revokeClearance_(admin, ref, reason) {
  return withLock_(() => {
    const why = String(reason || '').trim();
    if (why.length < 10) throw new Error('Please state the reason for revoking (at least 10 characters).');
    const req = getRequest_(ref);
    if (req.Status !== 'COMPLETED') throw new Error('Only completed clearances can be revoked.');
    const now = new Date();
    recordLedger_({ type: 'REVOKED', req, action: 'REVOKE', result: 'REVOKED', executedBy: admin, signer: 'HRMDD', at: now, details: why });
    updateRow_('Requests', req._row, { Status: 'REVOKED', 'Revoked At': now, 'Revoke Reason': why });
    audit_(ref, admin, 'REVOKED', why);
    return `${ref} marked as revoked. Its verification page now shows REVOKED.`;
  });
}
