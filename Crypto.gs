/**
 * DAP signing key: RSA-2048, RSASSA-PKCS1-v1_5 with SHA-256 (the scheme used by most digital signatures).
 *
 *  - The key pair is generated here, inside Apps Script (pure JavaScript, BigInt), by
 *    setupSigningKey() / setupSystem(). Randomness comes from Java's SecureRandom via Utilities.getUuid().
 *  - The PRIVATE key stays in Script Properties (only the project's editors can read it).
 *  - The PUBLIC key is listed in the DB sheet SigningKeys and published on every verification page,
 *    so anyone can check a signature in their own browser without trusting DAP's server.
 *  - Signing uses Apps Script's built-in Utilities.computeRsaSha256Signature().
 *
 * BigInt() is only called inside functions (never at top level), so this file loads on any runtime.
 */

const RSA_OID_DER_ = [0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01];
// DER prefix of DigestInfo for SHA-256 (PKCS #1 v1.5 signatures).
const SHA256_DIGESTINFO_ = [0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02,
  0x01, 0x05, 0x00, 0x04, 0x20];

/* ------------------------------------------------------------------ bytes and hashes */

function u8_(bytes) {
  return bytes.map((b) => b & 0xff);
}

function hex_(bytes) {
  return u8_(bytes).map((b) => ('0' + b.toString(16)).slice(-2)).join('');
}

/** SHA-256 of a string (UTF-8) or byte array, as lowercase hex. */
function sha256Hex_(value) {
  const d = typeof value === 'string'
    ? Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8)
    : Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value);
  return hex_(d);
}

/** Cryptographically random bytes (SecureRandom UUIDs, mixed through SHA-256). */
function randomBytes_(n) {
  const out = [];
  let i = 0;
  while (out.length < n) {
    const seed = `${Utilities.getUuid()}|${Utilities.getUuid()}|${Utilities.getUuid()}|${i++}|${Date.now()}`;
    u8_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed, Utilities.Charset.UTF_8))
      .forEach((b) => out.push(b));
  }
  return out.slice(0, n);
}

/* ------------------------------------------------------------------ BigInt arithmetic */

function bigFromBytes_(bytes) {
  return u8_(bytes).length ? BigInt('0x' + hex_(bytes)) : BigInt(0);
}

function bigToBytes_(x, len) {
  let h = x.toString(16);
  if (h.length % 2) h = '0' + h;
  const out = [];
  for (let i = 0; i < h.length; i += 2) out.push(parseInt(h.substr(i, 2), 16));
  while (len && out.length < len) out.unshift(0);
  return out;
}

function modPow_(base, exp, mod) {
  const ZERO = BigInt(0);
  const ONE = BigInt(1);
  let result = ONE;
  let b = base % mod;
  let e = exp;
  while (e > ZERO) {
    if (e & ONE) result = (result * b) % mod;
    e >>= ONE;
    b = (b * b) % mod;
  }
  return result;
}

function modInverse_(a, m) {
  const ZERO = BigInt(0);
  let [oldR, r] = [a % m, m];
  let [oldS, s] = [BigInt(1), ZERO];
  while (r !== ZERO) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
  }
  if (oldR !== BigInt(1)) throw new Error('No modular inverse.');
  return ((oldS % m) + m) % m;
}

function gcd_(a, b) {
  const ZERO = BigInt(0);
  while (b !== ZERO) [a, b] = [b, a % b];
  return a;
}

function smallPrimes_() {
  if (smallPrimes_.list) return smallPrimes_.list;
  const list = [];
  for (let n = 3; n < 2000; n += 2) {
    if (list.every((p) => p * p > n || n % p)) list.push(n);
  }
  smallPrimes_.list = list;
  return list;
}

/** Miller–Rabin with random bases, after trial division by small primes. */
function isProbablePrime_(n, rounds) {
  const ONE = BigInt(1);
  const TWO = BigInt(2);
  if (smallPrimes_().some((p) => n % BigInt(p) === BigInt(0))) return false;
  let d = n - ONE;
  let s = 0;
  while ((d & ONE) === BigInt(0)) { d >>= ONE; s++; }
  const byteLen = Math.ceil(n.toString(16).length / 2);
  for (let i = 0; i < rounds; i++) {
    const a = (bigFromBytes_(randomBytes_(byteLen)) % (n - BigInt(3))) + TWO;
    let x = modPow_(a, d, n);
    if (x === ONE || x === n - ONE) continue;
    let composite = true;
    for (let r = 1; r < s; r++) {
      x = (x * x) % n;
      if (x === n - ONE) { composite = false; break; }
    }
    if (composite) return false;
  }
  return true;
}

/** Random prime of exactly `bits` bits whose top two bits are set (so p·q has 2·bits bits). */
function randomPrime_(bits, e) {
  const ONE = BigInt(1);
  const TWO = BigInt(2);
  for (;;) {
    const bytes = randomBytes_(bits / 8);
    bytes[0] |= 0xc0;
    bytes[bytes.length - 1] |= 1;
    let p = bigFromBytes_(bytes);
    for (let k = 0; k < 4000; k++, p += TWO) {
      if (gcd_(p - ONE, e) !== ONE) continue;
      if (isProbablePrime_(p, 8)) return p;
    }
  }
}

/* ------------------------------------------------------------------ DER / PEM */

function derLen_(n) {
  if (n < 0x80) return [n];
  if (n < 0x100) return [0x81, n];
  return [0x82, n >> 8, n & 0xff];
}

function derTlv_(tag, content) {
  return [tag].concat(derLen_(content.length), content);
}

function derInt_(x) {
  const b = typeof x === 'number' ? [x] : bigToBytes_(x);
  if (b[0] & 0x80) b.unshift(0);
  return derTlv_(0x02, b);
}

function derSeq_(...parts) {
  return derTlv_(0x30, [].concat(...parts));
}

function pem_(label, der) {
  const b64 = Utilities.base64Encode(der.map((v) => (v > 127 ? v - 256 : v)));
  return `-----BEGIN ${label}-----\n${b64.match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;
}

function pemBytes_(pem) {
  return u8_(Utilities.base64Decode(String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')));
}

/** Reads one DER element at `pos`: { tag, start (content), end }. */
function derRead_(b, pos) {
  const tag = b[pos];
  let len = b[pos + 1];
  let start = pos + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let i = 0; i < n; i++) len = (len << 8) | b[start + i];
    start += n;
  }
  return { tag, start, end: start + len };
}

/** { n, e } from a SubjectPublicKeyInfo PEM. */
function publicKeyParts_(pem) {
  const b = pemBytes_(pem);
  const spki = derRead_(b, 0);
  const alg = derRead_(b, spki.start);
  const bits = derRead_(b, alg.end); // BIT STRING: first content byte = unused bits (0)
  const seq = derRead_(b, bits.start + 1);
  const n = derRead_(b, seq.start);
  const e = derRead_(b, n.end);
  return { n: bigFromBytes_(b.slice(n.start, n.end)), e: bigFromBytes_(b.slice(e.start, e.end)) };
}

/* ------------------------------------------------------------------ keys, signing, verification */

/** New RSA-2048 key pair: { privatePem (PKCS #8), publicPem (SPKI), keyId }. Takes a few seconds. */
function generateRsaKeyPair_() {
  const e = BigInt(65537);
  const ONE = BigInt(1);
  let p;
  let q;
  do {
    p = randomPrime_(1024, e);
    q = randomPrime_(1024, e);
  } while (p === q);
  if (q > p) [p, q] = [q, p];
  const n = p * q;
  const d = modInverse_(e, (p - ONE) * (q - ONE));
  const rsaPrivate = derSeq_(derInt_(0), derInt_(n), derInt_(e), derInt_(d), derInt_(p), derInt_(q),
    derInt_(d % (p - ONE)), derInt_(d % (q - ONE)), derInt_(modInverse_(q, p)));
  const algId = derSeq_(RSA_OID_DER_, [0x05, 0x00]);
  const pkcs8 = derSeq_(derInt_(0), algId, derTlv_(0x04, rsaPrivate));
  const spki = derSeq_(algId, derTlv_(0x03, [0].concat(derSeq_(derInt_(n), derInt_(e)))));
  return { privatePem: pem_('PRIVATE KEY', pkcs8), publicPem: pem_('PUBLIC KEY', spki), keyId: keyIdOf_(spki) };
}

/** Key ID = first 16 hex digits of the SHA-256 of the public key (SPKI DER), e.g. 3F9A-71C0-4B2E-D815. */
function keyIdOf_(spkiBytes) {
  return sha256Hex_(spkiBytes.map((v) => (v > 127 ? v - 256 : v))).slice(0, 16).toUpperCase().match(/.{4}/g).join('-');
}

function keyIdOfPem_(publicPem) {
  return keyIdOf_(pemBytes_(publicPem));
}

/** RSASSA-PKCS1-v1_5 / SHA-256 signature check (pure JavaScript). */
function rsaVerify_(text, signatureB64, publicPem) {
  try {
    const { n, e } = publicKeyParts_(publicPem);
    const k = Math.ceil(n.toString(16).length / 2);
    const sig = u8_(Utilities.base64Decode(String(signatureB64)));
    if (sig.length !== k) return false;
    const em = bigToBytes_(modPow_(bigFromBytes_(sig), e, n), k);
    const hash = u8_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8));
    const t = SHA256_DIGESTINFO_.concat(hash);
    const expected = [0x00, 0x01];
    for (let i = 0; i < k - t.length - 3; i++) expected.push(0xff);
    expected.push(0x00);
    const full = expected.concat(t);
    return full.length === em.length && full.every((v, i) => v === em[i]);
  } catch (err) {
    return false;
  }
}

/** The active signing key { id, privatePem, publicPem }, or null if none has been set up. */
function signingKey_() {
  const privatePem = prop_('SIGNING_PRIVATE_KEY');
  const id = prop_('SIGNING_KEY_ID');
  if (!privatePem || !id) return null;
  return { id, privatePem, publicPem: prop_('SIGNING_PUBLIC_KEY') };
}

/** Public key PEM for a Key ID (current or retired), from the SigningKeys sheet. */
function publicKeyFor_(keyId) {
  if (!keyId) return '';
  const current = signingKey_();
  if (current && current.id === keyId && current.publicPem) return current.publicPem;
  const row = readObjects_('SigningKeys').find((r) => String(r['Key ID']) === String(keyId));
  return row ? String(row['Public Key (PEM)']) : '';
}

/** Signs `text` with the active key; returns base64. */
function rsaSign_(text, key) {
  return Utilities.base64Encode(Utilities.computeRsaSha256Signature(text, key.privatePem, Utilities.Charset.UTF_8));
}

/** Creates the signing key if there is none. Returns the key (or null if generation failed). */
function ensureSigningKey_() {
  const existing = signingKey_();
  if (existing) return existing;
  try {
    return installSigningKey_(generateRsaKeyPair_());
  } catch (err) {
    console.error('Signing key generation failed: ' + (err.stack || err));
    audit_('', 'system', 'SIGNING_KEY_ERROR', String(err.message || err));
    return null;
  }
}

function installSigningKey_(pair) {
  // Self-test before use: sign with Apps Script, verify with the public key.
  const probe = `DAP E-Clearance signing key self-test ${pair.keyId}`;
  const key = { id: pair.keyId, privatePem: pair.privatePem, publicPem: pair.publicPem };
  if (!rsaVerify_(probe, rsaSign_(probe, key), pair.publicPem)) throw new Error('Signing key self-test failed.');

  const old = signingKey_();
  const props = PropertiesService.getScriptProperties();
  props.setProperty('SIGNING_PRIVATE_KEY', pair.privatePem);
  props.setProperty('SIGNING_PUBLIC_KEY', pair.publicPem);
  props.setProperty('SIGNING_KEY_ID', pair.keyId);
  if (old) {
    const row = readObjects_('SigningKeys').find((r) => String(r['Key ID']) === old.id);
    if (row) updateRow_('SigningKeys', row._row, { 'Retired At': new Date() });
  }
  appendObjects_('SigningKeys', [{ 'Key ID': pair.keyId, 'Public Key (PEM)': pair.publicPem, 'Created At': new Date() }]);
  audit_('', currentUser_() || ECL.HOST_EMAIL, 'SIGNING_KEY_CREATED', pair.keyId);
  return key;
}

/** Editor: creates DAP's signing key if there is none, and prints its Key ID and public key. */
function setupSigningKey() {
  const key = ensureSigningKey_();
  if (!key) throw new Error('Could not create the signing key (see the log).');
  console.log(`DAP signing key ID: ${key.id}\nRecord this Key ID in the system's documentation.\n\n${key.publicPem}`);
  return key.id;
}

/**
 * Editor: replaces the signing key (e.g. if the private key may have been exposed). Earlier signatures
 * stay verifiable: their Key ID still points to the retired public key in the SigningKeys sheet.
 */
function rotateSigningKey() {
  const key = installSigningKey_(generateRsaKeyPair_());
  console.log(`New DAP signing key ID: ${key.id}`);
  return key.id;
}
