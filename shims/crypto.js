// Stand-in for Node's "crypto", used only by the Telegram library (GramJS).
//
// GramJS calls the Node API: createHash("sha1"/"sha256").update().digest()
// to derive the auth key and message ids, createCipheriv("aes-256-ctr") for the
// obfuscated transport, pbkdf2Sync for the two-step password and randomBytes.
// A phone has none of these (no crypto.subtle either), so they are provided in
// plain JavaScript. The old shim threw on createHash, which made the very first
// handshake with Telegram fail, so sign-in could never complete.
const { Buffer } = require('buffer');
const { sha1 } = require('@noble/hashes/sha1');
const { sha256 } = require('@noble/hashes/sha256');
const { sha512 } = require('@noble/hashes/sha512');
const { pbkdf2 } = require('@noble/hashes/pbkdf2');
// GramJS's own pure-JS AES-CTR (it already ships this for browsers).
const ctr = require('telegram/crypto/crypto');

const HASHES = { sha1, sha256, sha512 };
const pick = name => {
  const h = HASHES[String(name).toLowerCase().replace('-', '')];
  if (!h) throw new Error(`crypto: hash "${name}" is not supported in this build`);
  return h;
};
const bytes = d => (typeof d === 'string' ? Buffer.from(d) : d);

function secureRandom(out) {
  const root = typeof globalThis !== 'undefined' ? globalThis : {};
  const crypto = root.crypto || (root.window && root.window.crypto);
  if (!crypto || typeof crypto.getRandomValues !== 'function') {
    throw new Error('Telegram crypto shim: secure getRandomValues() is unavailable in this Android runtime');
  }
  crypto.getRandomValues(out);
  return out;
}

function randomBytes(n) {
  return Buffer.from(secureRandom(new Uint8Array(n)));
}

function createHash(algorithm) {
  const h = pick(algorithm).create();
  const api = {
    update(data) {
      h.update(bytes(data));
      return api;
    },
    digest(encoding) {
      const out = Buffer.from(h.digest());
      return encoding ? out.toString(encoding) : out;
    },
  };
  return api;
}

function pbkdf2Sync(password, salt, iterations, keylen, digest) {
  return Buffer.from(pbkdf2(pick(digest || 'sha1'), bytes(password), bytes(salt), { c: iterations, dkLen: keylen }));
}

module.exports = {
  randomBytes,
  randomFillSync: buf => secureRandom(buf),
  createHash,
  pbkdf2Sync,
  createCipheriv: ctr.createCipheriv,
  createDecipheriv: ctr.createDecipheriv,
};
