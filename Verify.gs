/**
 * Public verification page opened by the QR code: ?v=<Ref No>&k=<code> (?verify= also accepted).
 * Serve it from a second deployment whose access is "Anyone" and put its /exec URL in
 * Settings → VERIFY_URL. Shows minimal details only. The code (an HMAC of the reference number)
 * prevents looking up other clearances by guessing reference numbers.
 */
function verifySecret_() {
  let s = prop_('VERIFY_SECRET');
  if (!s) {
    s = Utilities.getUuid() + Utilities.getUuid();
    setProp_('VERIFY_SECRET', s);
  }
  return s;
}

/** 8-character code derived from the reference number (40 bits; not guessable). */
function verifyCode_(ref) {
  return base32_(Utilities.computeHmacSha256Signature(String(ref), verifySecret_()), 8);
}

/** Signatures on a clearance (latest ledger record per row), for the verification page. */
function clearanceSignatures_(ref) {
  let records = [];
  try { records = readLedger_().filter((r) => r['Ref No'] === ref); } catch (err) { return []; }
  const latest = {};
  records.forEach((r) => {
    if (r['Row ID'] && (LEDGER_SIGNED_TYPES.indexOf(r.Type) >= 0 || r.Type === 'REOPENED')) latest[r['Row ID']] = r;
  });
  return Object.keys(latest).map((k) => latest[k]).filter((r) => r.Type !== 'REOPENED')
    .sort((a, b) => rowOrder_(a['Row ID']) - rowOrder_(b['Row ID']));
}

function verifyPage_(p) {
  const ref = String(p.v || p.verify || '').trim().toUpperCase();
  const code = String(p.k || '').trim().toUpperCase();
  let req = null;
  try {
    req = readObjects_('Requests').find((r) => r['Ref No'] === ref);
  } catch (err) {
    req = null;
  }
  const valid = req && code && code === String(req['Verify Code'] || '') &&
    (req.Status === 'COMPLETED' || req.Status === 'REVOKED');

  let body;
  if (!valid) {
    body = `
<div style="text-align:center; padding: 10px 0 20px;">
  <div style="display:inline-block; background:#fdecea; color:#B3261E; font-weight:bold; padding:10px 18px; border-radius:20px;">NOT FOUND</div>
  <p>This clearance could not be verified. Please check that you scanned the QR code on an official
  DAP electronic clearance, or contact the HRMDD at clearance@dap.edu.ph.</p>
</div>`;
  } else {
    const revoked = req.Status === 'REVOKED';
    body = `
<div style="text-align:center; padding: 4px 0 10px;">
  <div style="display:inline-block; background:${revoked ? '#fdecea' : '#e6f4ea'}; color:${revoked ? '#B3261E' : '#1E7B34'};
    font-weight:bold; padding:10px 18px; border-radius:20px; font-size:18px;">
    ${revoked ? '&#10007; REVOKED' : '&#10003; VALID ELECTRONIC CLEARANCE'}</div>
</div>
${detailsTable_([
  ['Reference No.', req['Ref No']],
  ['Employee', req['Employee Name (HRIS)']],
  ['Date of Effectivity', formatLongDate_(req['Date of Effectivity'])],
  ['Clearance completed', formatLongDate_(req['Finalized At'] || req['Completed At'])],
  ['Issued by', 'Development Academy of the Philippines — HRMDD'],
].concat(req['PDF SHA-256'] ? [['PDF fingerprint (SHA-256)', req['PDF SHA-256']]] : [])
  .concat(revoked ? [['Revoked on', formatLongDate_(req['Revoked At'])]] : []))}
${revoked ? '<p style="color:#B3261E;">This clearance has been revoked by the HRMDD and is no longer valid. Please contact clearance@dap.edu.ph.</p>'
    : linkButton_(req['PDF URL'], 'View Clearance PDF')}
${signatureListHtml_(req)}
<p style="font-size:12px; color:#777; text-align:center;">Issued through the DAP E-Clearance System under
MC-2026-014, <i>Electronic Clearance Processing</i>.</p>`;
  }
  return HtmlService.createHtmlOutput(brandedEmail_('Clearance Verification', body,
    'DAP E-Clearance System · Verification'))
    .setTitle('DAP E-Clearance Verification')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Table of the clearance's signatures, each linking to its own verification page. */
function signatureListHtml_(req) {
  const sigs = clearanceSignatures_(req['Ref No']);
  if (!sigs.length) return '';
  const rows = sigs.map((r, i) => {
    const url = signatureQrUrl_(r.Seq, r.Code);
    const who = r.Type === 'DEEMED' ? 'Deemed cleared (deadline lapsed)' : r.Signer;
    return `<tr${i % 2 === 0 ? ' style="background-color:#f2f2f2;"' : ''}>
      <td style="padding:8px; border:1px solid #ddd;">Part ${escapeHtml_(r.Part)} · ${escapeHtml_(r.Office)}</td>
      <td style="padding:8px; border:1px solid #ddd;">${escapeHtml_(who)}<br><span style="color:#777;">${escapeHtml_(r['Signed At'])}</span></td>
      <td style="padding:8px; border:1px solid #ddd; white-space:nowrap;">${url ? `<a href="${url}" target="_blank">${escapeHtml_(r.Code)}</a>` : escapeHtml_(r.Code)}</td>
    </tr>`;
  }).join('');
  return `<p style="margin-top:20px;"><b>Signatures</b> (each code opens that signature's own verification)</p>
<table style="width:100%; border-collapse:collapse; font-size:13px;">${rows}</table>`;
}
