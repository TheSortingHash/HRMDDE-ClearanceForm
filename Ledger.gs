/**
 * Signature ledger: a tamper-evident, append-only record of every signature and decision.
 *
 * Each record (DB sheet "Ledger", one row per event) is sealed three ways:
 *  1. Hash  — SHA-256 of the record's text, which also contains the previous record's hash (a chain:
 *             changing any old record breaks every link after it).
 *  2. Code  — a 12-character code derived from the hash with a secret (printed on the form and in
 *             the QR link; lets the page find the record and proves the QR was issued by the system).
 *  3. Signature — RSA-2048 signature of the record's text with DAP's signing key (Crypto.gs). Anyone can
 *             check it in their browser with DAP's public key.
 *
 * Nightly, the hash of the latest record (the "ledger fingerprint") is emailed to the ledger custodian
 * (Settings → LEDGER_CUSTODIAN). That copy sits outside HRMDD's control: if the ledger were ever
 * rewritten, the recomputed fingerprint would no longer match the email. The email has a one-click
 * "Check this fingerprint" link (?ledger=<seq>&fp=<fingerprint>).
 *
 * Record types: SIGNATURE (an officer's action), DEEMED (deadline lapsed), DEMO (demo fast-forward),
 * REOPENED (HRMDD reopened a row), ISSUED (final PDF, with its SHA-256), REVOKED (clearance revoked).
 *
 * Emails in the signed text are masked and hashed (never written in full), because the record text is
 * shown on the public verification page.
 */
const LEDGER_GENESIS = '0000000000000000000000000000000000000000000000000000000000000000';
const LEDGER_SIGNED_TYPES = ['SIGNATURE', 'DEEMED', 'DEMO'];

/* ------------------------------------------------------------------ helpers */

/** a.barawidan@dap.edu.ph → a.********n@dap.edu.ph */
function maskEmail_(email) {
  const e = String(email || '').trim().toLowerCase();
  const at = e.indexOf('@');
  if (at < 1) return e;
  const local = e.slice(0, at);
  const keep = local.length <= 3 ? 1 : 2;
  const tail = local.length <= 3 ? '' : local.slice(-1);
  return local.slice(0, keep) + '*'.repeat(Math.max(3, local.length - keep - tail.length)) + tail + e.slice(at);
}

/** In signed text: masked email plus the SHA-256 of the full address (provable, not readable). */
function accountLine_(value) {
  const v = String(value || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+$/.test(v) ? `${maskEmail_(v)} sha256:${sha256Hex_(v)}` : String(value || '');
}

/** 32-character alphabet without 0/O, 1/I. */
const CODE_ALPHABET_ = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function base32_(bytes, length) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (let i = 0; i < bytes.length && out.length < length; i++) {
    value = ((value << 8) | (bytes[i] & 0xff)) & 0xffff;
    bits += 8;
    while (bits >= 5 && out.length < length) {
      out += CODE_ALPHABET_[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out;
}

/** 12-character signature code for a record hash, shown as XXXX-XXXX-XXXX. */
function ledgerCode_(hash) {
  const raw = base32_(Utilities.computeHmacSha256Signature('ledger:' + hash, verifySecret_()), 12);
  return raw.match(/.{4}/g).join('-');
}

function normCode_(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** The exact text that is hashed and signed. Built only from stored ledger fields. */
function ledgerPayload_(r) {
  return [
    'DAP E-Clearance Ledger Record v1',
    `Seq: ${r.Seq}`,
    `Type: ${r.Type}`,
    `Clearance: ${r['Ref No']}`,
    `Employee: ${r.Employee}`,
    `Row: ${r['Row ID']}`,
    `Part: ${r.Part}`,
    `Office: ${r.Office}`,
    `Officer of record: ${r['Officer of Record']}`,
    `Officer account: ${accountLine_(r['Officer Email'])}`,
    `Executed by: ${accountLine_(r['Executed By'])}`,
    `Signer: ${r.Signer}`,
    `Action: ${r.Action}`,
    `Result: ${r.Result}`,
    `Signed at: ${new Date(Number(r['Signed At (ms)'])).toISOString()}`,
    `Details SHA-256: ${r['Details SHA-256']}`,
    `Attachment SHA-256: ${r['Attachment SHA-256']}`,
    `Supersedes: ${r.Supersedes}`,
    `Key ID: ${r['Key ID']}`,
    `Previous: ${r['Prev Hash']}`,
  ].join('\n');
}

function fmtSeconds_(d) {
  return Utilities.formatDate(d, TZ, 'd MMM yyyy, h:mm:ss a');
}

/** Ledger records in order (all values as text). */
function readLedger_() {
  return readObjects_('Ledger').sort((a, b) => Number(a.Seq) - Number(b.Seq));
}

/* ------------------------------------------------------------------ writing */

/**
 * Appends one sealed record. Callers hold the script lock.
 * e = { type, req, sig?, action, result, executedBy, signer, at, details?, attachmentHash?, supersedes? }
 * Returns the stored record (with Seq, Hash and Code).
 */
function recordLedger_(e) {
  const sh = table_('Ledger');
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  let seq = 1;
  let prev = LEDGER_GENESIS;
  if (sh.getLastRow() >= 2) {
    const last = sh.getRange(sh.getLastRow(), 1, 1, headers.length).getValues()[0];
    seq = Number(last[headers.indexOf('Seq')]) + 1;
    prev = String(last[headers.indexOf('Hash')]);
  }
  const key = ensureSigningKey_();
  const sig = e.sig || {};
  const at = e.at || new Date();
  const details = String(e.details || '');
  const r = {
    Seq: String(seq), Type: e.type, 'Ref No': String(e.req['Ref No']), Employee: String(e.req['Employee Name (HRIS)']),
    'Row ID': String(sig['Row ID'] || ''), Part: String(sig.Part || ''), Office: String(sig.Office || ''),
    'Officer of Record': String(sig['Officer Name'] || ''), 'Officer Email': String(sig['Officer Email'] || '').toLowerCase(),
    'Executed By': String(e.executedBy || ''), Signer: String(e.signer || ''),
    Action: String(e.action || ''), Result: String(e.result || ''),
    'Signed At': fmtSeconds_(at), 'Signed At (ms)': String(at.getTime()),
    'Details SHA-256': details ? sha256Hex_(details) : '', 'Attachment SHA-256': String(e.attachmentHash || ''),
    Supersedes: String(e.supersedes || ''), 'Key ID': key ? key.id : '', 'Prev Hash': prev,
  };
  const payload = ledgerPayload_(r);
  r.Hash = sha256Hex_(payload);
  r.Code = ledgerCode_(r.Hash);
  r.Signature = key ? rsaSign_(payload, key) : '';
  appendObjects_('Ledger', [r]);
  return r;
}

/** Records an officer's / system's decision on a signatory row. */
function recordSignature_(req, sig, o) {
  return recordLedger_(Object.assign({ req, sig }, o));
}

/* ------------------------------------------------------------------ checking */

/** Integrity of one record against its neighbours: { intact, codeOk, linkedPrev, linkedNext, rsa }. */
function recordChecks_(r, prevRec, nextRec) {
  const hash = sha256Hex_(ledgerPayload_(r));
  const pem = publicKeyFor_(r['Key ID']);
  return {
    hash,
    intact: hash === String(r.Hash),
    codeOk: normCode_(ledgerCode_(hash)) === normCode_(r.Code),
    linkedPrev: String(r['Prev Hash']) === (prevRec ? String(prevRec.Hash) : LEDGER_GENESIS),
    linkedNext: !nextRec || String(nextRec['Prev Hash']) === String(r.Hash),
    rsa: r.Signature ? (pem ? rsaVerify_(ledgerPayload_(r), r.Signature, pem) : null) : null,
  };
}

/**
 * Checks the whole chain (or up to record `upTo`): every hash recomputed, every link, every code, every
 * RSA signature. Returns { ok, count, lastHash, problems: [{seq, problem}] }.
 */
function checkLedgerChain_(records, upTo) {
  const list = upTo ? records.filter((r) => Number(r.Seq) <= upTo) : records;
  const problems = [];
  let prevHash = LEDGER_GENESIS;
  list.forEach((r, i) => {
    if (Number(r.Seq) !== i + 1) problems.push({ seq: r.Seq, problem: `out of sequence (expected #${i + 1})` });
    const hash = sha256Hex_(ledgerPayload_(r));
    if (hash !== String(r.Hash)) problems.push({ seq: r.Seq, problem: 'record text changed after it was sealed' });
    if (String(r['Prev Hash']) !== prevHash) problems.push({ seq: r.Seq, problem: 'link to the previous record is broken' });
    if (normCode_(ledgerCode_(hash)) !== normCode_(r.Code)) problems.push({ seq: r.Seq, problem: 'signature code does not match' });
    if (r.Signature) {
      const pem = publicKeyFor_(r['Key ID']);
      if (!pem || !rsaVerify_(ledgerPayload_(r), r.Signature, pem)) {
        problems.push({ seq: r.Seq, problem: 'RSA signature does not verify with DAP\'s public key' });
      }
    }
    prevHash = hash; // the next record must link to the hash this record SHOULD have
  });
  return { ok: !problems.length, count: list.length, lastHash: list.length ? prevHash : LEDGER_GENESIS, problems };
}

/** Editor: checks the entire ledger and prints the result. */
function verifyLedger() {
  const res = checkLedgerChain_(readLedger_());
  console.log(res.ok ? `Ledger OK: ${res.count} record(s). Fingerprint ${res.lastHash}`
    : `LEDGER PROBLEMS (${res.problems.length}):\n` + res.problems.map((p) => `  #${p.seq}: ${p.problem}`).join('\n'));
  return res;
}

/* ------------------------------------------------------------------ nightly fingerprint */

/** "9f3a71c0…" → "9F3A71C0 4B2ED815 …" */
function groupHex_(hex) {
  return String(hex).toUpperCase().match(/.{1,8}/g).join(' ');
}

function ledgerCheckUrl_(seq, hash) {
  const base = String(setting_('VERIFY_URL') || '').trim();
  return base ? `${base}?ledger=${seq}&fp=${String(hash).toLowerCase()}` : '';
}

/**
 * Daily trigger (11 PM Manila): emails the ledger fingerprint to Settings → LEDGER_CUSTODIAN when new
 * records were added since the last email. The whole chain is checked first; a failed check is reported.
 */
function sendLedgerFingerprint() {
  const to = String(setting_('LEDGER_CUSTODIAN') || '').trim();
  if (!to) return 'No LEDGER_CUSTODIAN set.';
  const records = readLedger_();
  if (!records.length) return 'Ledger is empty.';
  const last = records[records.length - 1];
  const lastSent = Number(prop_('LEDGER_ANCHOR_SEQ') || 0);
  if (Number(last.Seq) <= lastSent) return 'No new records since the last fingerprint.';

  const check = checkLedgerChain_(records);
  const now = new Date();
  const signatures = records.filter((r) => LEDGER_SIGNED_TYPES.indexOf(r.Type) >= 0).length;
  const link = ledgerCheckUrl_(last.Seq, last.Hash);
  const warning = check.ok ? '' : `
<p style="background:#fdecea; color:#B3261E; padding:12px; border-radius:6px;"><b>Ledger check failed.</b>
${check.problems.slice(0, 5).map((p) => `Record #${escapeHtml_(p.seq)}: ${escapeHtml_(p.problem)}.`).join('<br>')}
<br>Please inform HRMDD and the Internal Affairs Office.</p>`;
  const inner = `
<p>This is the nightly fingerprint of the DAP E-Clearance signature ledger. <b>Please keep this email.</b>
No action is needed.</p>
<p>The fingerprint stands for every signature recorded up to the time below. If any of those records were
later changed, even by the system's administrators, the ledger would no longer produce this fingerprint.
Auditors can check it at any time with the button below.</p>
${warning}
${detailsTable_([
  ['As of', fmtSeconds_(now)],
  ['Ledger records to date', `${last.Seq} (signatures and decisions: ${signatures})`],
  ['New since the last fingerprint', String(Number(last.Seq) - lastSent)],
  ['Last record', `#${last.Seq} · ${last['Signed At']}`],
  ['Ledger check', check.ok ? 'All records intact' : `${check.problems.length} problem(s) found`],
])}
<p style="text-align:center; font-family: 'Courier New', monospace; font-size: 15px; background:#f2f2f2; padding:12px;
  border-radius:6px; word-break: break-all;"><b>Ledger fingerprint</b><br>${groupHex_(last.Hash)}</p>
${link ? linkButton_(link, 'Check this fingerprint') : ''}`;
  sendMail_(to, subject_(`Ledger fingerprint · ${fmtDate_(now)}`), 'Ledger Fingerprint', inner);
  appendObjects_('LedgerAnchors', [{
    'Sent At': now, 'Up to Seq': String(last.Seq), Fingerprint: last.Hash, Recipient: to,
    'Chain Check': check.ok ? 'OK' : `${check.problems.length} problem(s)`,
  }]);
  setProp_('LEDGER_ANCHOR_SEQ', String(last.Seq));
  audit_('', 'system', 'LEDGER_FINGERPRINT', `#${last.Seq} ${last.Hash} → ${to}`);
  return `Fingerprint #${last.Seq} sent to ${to}.`;
}

/* ------------------------------------------------------------------ public pages */

/**
 * URL in a signature's QR code, kept as short as possible so the small QR stays easy to scan:
 * the generic /macros/s/<id>/exec form (works for an "Anyone" deployment) and one parameter, s=<seq>.<code>.
 */
function signatureQrUrl_(seq, code) {
  const base = String(setting_('VERIFY_URL') || '').trim()
    .replace(/^https:\/\/script\.google\.com\/a\/macros\/[^/]+\/s\//, 'https://script.google.com/macros/s/');
  return base && seq && code ? `${base}?s=${seq}.${normCode_(code)}` : '';
}

function badge_(text, kind) {
  const c = { ok: ['#e6f4ea', '#1E7B34'], warn: ['#fff4e5', '#8a5300'], bad: ['#fdecea', '#B3261E'] }[kind];
  return `<div style="text-align:center; padding: 4px 0 10px;"><div style="display:inline-block; background:${c[0]};
    color:${c[1]}; font-weight:bold; padding:10px 18px; border-radius:20px; font-size:17px;">${text}</div></div>`;
}

function publicPage_(title, body, script) {
  return HtmlService.createHtmlOutput(brandedEmail_(title, body, 'DAP E-Clearance System · Verification') + (script || ''))
    .setTitle('DAP E-Clearance Verification')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function notFoundBody_(what) {
  return `${badge_('NOT FOUND', 'bad')}
<p>This ${what} could not be verified. Please check that you scanned a QR code on an official DAP electronic
clearance, or contact the HRMDD at clearance@dap.edu.ph.</p>`;
}

/** Human description of a record's decision. */
function ledgerActionLabel_(r) {
  if (r.Type === 'DEEMED') return 'Deemed cleared (MC-2026-014 §III.E): the office did not act by the deadline';
  if (r.Type === 'REOPENED') return 'Reopened by HRMDD';
  return (ACTIONS[r.Action] && ACTIONS[r.Action].label) || r.Action;
}

/** ?s=<seq>.<code> (or ?s=<seq>&k=<code>): one signature. */
function signaturePage_(p) {
  const parts = String(p.s || '').trim().split('.');
  const seq = Number(parts[0]);
  const code = normCode_(parts[1] || p.k);
  let records = [];
  try { records = readLedger_(); } catch (err) { records = []; }
  const i = records.findIndex((r) => Number(r.Seq) === seq);
  const r = records[i];
  if (!r || !code || normCode_(r.Code) !== code || LEDGER_SIGNED_TYPES.indexOf(r.Type) < 0) {
    return publicPage_('Signature Verification', notFoundBody_('signature'));
  }

  const chk = recordChecks_(r, records[i - 1], records[i + 1]);
  const later = records.slice(i + 1).find((x) => x['Ref No'] === r['Ref No'] && x['Row ID'] === r['Row ID'] &&
    (LEDGER_SIGNED_TYPES.indexOf(x.Type) >= 0 || x.Type === 'REOPENED'));
  let req = null;
  try { req = readObjects_('Requests').find((x) => x['Ref No'] === r['Ref No']); } catch (err) { req = null; }

  let badge;
  if (!chk.intact || !chk.codeOk || chk.rsa === false) badge = badge_('&#10007; ALTERED: THIS RECORD FAILS ITS CHECKS', 'bad');
  else if (later && later.Type === 'REOPENED') badge = badge_('SUPERSEDED: REOPENED BY HRMDD', 'warn');
  else if (later) badge = badge_('SUPERSEDED BY A LATER ACTION', 'warn');
  else if (r.Result === 'CLEARED' || r.Result === 'DEEMED_CLEARED') {
    badge = badge_(r.Type === 'DEEMED' ? '&#10003; VALID RECORD: DEEMED CLEARED' : '&#10003; VALID ELECTRONIC SIGNATURE', 'ok');
  } else badge = badge_(`&#10003; VALID RECORD: ${escapeHtml_(ledgerActionLabel_(r)).toUpperCase()}`, 'ok');

  const executed = r.Type === 'DEEMED' ? 'System (no officer action; the deadline lapsed)'
    : `${r.Signer} · ${maskEmail_(r['Executed By'])} (signed in with a DAP Google account)`;
  const anchors = (() => { try { return readObjects_('LedgerAnchors'); } catch (err) { return []; } })();
  const anchor = anchors.filter((a) => Number(a['Up to Seq']) >= seq)
    .sort((a, b) => Number(a['Up to Seq']) - Number(b['Up to Seq']))[0];
  const chain = chk.linkedPrev && chk.linkedNext
    ? `Intact: record #${r.Seq} of ${records.length}, linked to ${i > 0 ? '#' + records[i - 1].Seq : 'the start of the ledger'}` +
      `${records[i + 1] ? ' and #' + records[i + 1].Seq : ''}`
    : 'BROKEN: a neighbouring record does not link to this one';

  const rows = [
    ['Signed for', `Part ${r.Part} · ${r.Office}`],
    ['Action', ledgerActionLabel_(r)],
    ['Officer of record', r['Officer of Record']],
    ['Executed by', executed],
    ['Date and time', `${r['Signed At']} (Philippine time)`],
    ['Clearance', `${r['Ref No']} · ${r.Employee}`],
  ];
  if (r['Attachment SHA-256']) rows.push(['Turnover report fingerprint (SHA-256)', r['Attachment SHA-256']]);
  rows.push(['Signature ID', `#${r.Seq}`], ['Signature code', r.Code], ['Ledger chain', chain],
    ['Ledger fingerprint', anchor ? `Included in the fingerprint emailed to the ledger custodian on ${fmtSeconds_(anchor['Sent At'] instanceof Date ? anchor['Sent At'] : new Date(anchor['Sent At']))}`
      : 'Will be included in tonight\'s fingerprint email to the ledger custodian'],
    ['DAP signing key', r['Key ID'] ? `Key ID ${r['Key ID']} · server check: ${chk.rsa ? 'signature valid' : chk.rsa === false ? 'SIGNATURE INVALID' : 'public key not found'}` : 'Not signed with a key (recorded before the key was set up)']);

  let notes = '';
  if (later && later.Type === 'REOPENED') {
    notes += `<p style="color:#8a5300;">HRMDD reopened this row on ${escapeHtml_(later['Signed At'])}. This signature no longer applies;
the office acts on the row again.</p>`;
  } else if (later) {
    notes += `<p style="color:#8a5300;">A later action replaced this one: <b>${escapeHtml_(ledgerActionLabel_(later))}</b> on
${escapeHtml_(later['Signed At'])} (record #${escapeHtml_(later.Seq)}).</p>`;
  }
  if (req && req.Status === 'REVOKED') {
    notes += '<p style="color:#B3261E;">The clearance this signature belongs to has been revoked by the HRMDD.</p>';
  }
  if (r.Type === 'DEMO') notes += '<p style="color:#8a5300;">This is a demonstration record (demo mode).</p>';

  const pem = publicKeyFor_(r['Key ID']);
  const browserCheck = r.Signature && pem ? `
<div style="border:1px solid #ddd; border-radius:6px; padding:12px; margin-top:10px;">
  <b>Check it yourself</b>
  <p id="bc" style="margin:6px 0;">Checking the signature in your browser with DAP's public key…</p>
  <details style="font-size:12px;"><summary>Technical details (the signed record, its hash, signature and DAP's public key)</summary>
    <p><b>Signed record</b></p><pre id="payload" style="white-space:pre-wrap; word-break:break-all; background:#f6f6f6; padding:8px;">${escapeHtml_(ledgerPayload_(r))}</pre>
    <p><b>SHA-256 hash</b><br><code style="word-break:break-all;">${escapeHtml_(r.Hash)}</code></p>
    <p><b>RSA signature (base64)</b><br><code id="sig" style="word-break:break-all;">${escapeHtml_(r.Signature)}</code></p>
    <p><b>DAP public key (Key ID ${escapeHtml_(r['Key ID'])})</b></p><pre id="pub" style="white-space:pre-wrap; word-break:break-all; background:#f6f6f6; padding:8px;">${escapeHtml_(pem)}</pre>
  </details>
</div>` : '';
  const script = browserCheck ? `<script>
(function () {
  var out = document.getElementById('bc');
  function b64(s) { var b = atob(s.replace(/-----[^-]+-----/g, '').replace(/\\s+/g, '')); var u = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  var payload = document.getElementById('payload').textContent;
  var expectHash = ${JSON.stringify(String(r.Hash))};
  if (!window.crypto || !crypto.subtle) { out.textContent = 'Your browser cannot run this check here; the server check above still applies.'; return; }
  var data = new TextEncoder().encode(payload);
  crypto.subtle.digest('SHA-256', data).then(function (h) {
    var hex = Array.prototype.map.call(new Uint8Array(h), function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return crypto.subtle.importKey('spki', b64(document.getElementById('pub').textContent),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']).then(function (key) {
      return crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64(document.getElementById('sig').textContent), data);
    }).then(function (ok) {
      var good = ok && hex === expectHash;
      out.innerHTML = good ? '<span style="color:#1E7B34; font-weight:bold;">&#10003; Verified in your browser:</span> ' +
        'this record was signed with DAP\\'s key and has not been changed.'
        : '<span style="color:#B3261E; font-weight:bold;">&#10007; Failed:</span> the record does not match its signature.';
      out.setAttribute('data-result', good ? 'valid' : 'invalid');
    });
  }).catch(function (e) { out.textContent = 'Could not run the check in this browser (' + e + ').'; });
})();
</script>` : '';

  const body = `${badge}${notes}${detailsTable_(rows)}${browserCheck}
<p style="font-size:12px; color:#777; text-align:center;">Electronic signature recorded by the DAP E-Clearance System
under MC-2026-014, <i>Electronic Clearance Processing</i>. Account addresses are partly hidden for privacy.</p>`;
  return publicPage_('Signature Verification', body, script);
}

/** ?ledger=<seq>&fp=<fingerprint>: compares the ledger as it is now with a fingerprint emailed earlier. */
function ledgerCheckPage_(p) {
  const seq = Number(String(p.ledger || '').trim());
  const fp = String(p.fp || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  let records = [];
  try { records = readLedger_(); } catch (err) { records = []; }
  if (!seq || fp.length !== 64 || seq > records.length) {
    return publicPage_('Ledger Check', `${badge_('CANNOT CHECK', 'bad')}<p>The link is incomplete, or the ledger has fewer
than ${escapeHtml_(String(seq || '?'))} records. Use the button in an original ledger fingerprint email.</p>`);
  }
  const res = checkLedgerChain_(records, seq);
  const match = res.ok && res.lastHash === fp && String(records[seq - 1].Hash) === fp;
  const body = `${match ? badge_('&#10003; MATCHES: LEDGER UNCHANGED', 'ok') : badge_('&#10007; DOES NOT MATCH: LEDGER CHANGED', 'bad')}
<p>${match ? `The first ${seq} ledger records are exactly as they were when this fingerprint was emailed.`
    : 'The ledger no longer produces the fingerprint in the email, so records up to that point were changed afterwards. ' +
      'Please inform HRMDD and the Internal Affairs Office.'}</p>
${detailsTable_([
  ['Records checked', `#1 to #${seq}`],
  ['Fingerprint in the email', groupHex_(fp)],
  ['Fingerprint recomputed now', groupHex_(res.lastHash)],
  ['Records added since', String(records.length - seq)],
].concat(res.problems.slice(0, 5).map((x) => [`Problem at #${x.seq}`, x.problem])))}`;
  return publicPage_('Ledger Check', body);
}
