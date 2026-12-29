const $ = id => document.getElementById(id);
// End-to-end encryption using the browser's built-in Web Crypto. Nothing home-made.
const NoxaCrypto = (() => {
  const enc = new TextEncoder(), dec = new TextDecoder(), s = crypto.subtle;
  const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const unb64 = str => Uint8Array.from(atob(str), c => c.charCodeAt(0));
  const curve = { name: 'ECDH', namedCurve: 'P-256' };

  // One password gives two unrelated secrets: one to sign in (sent to the server),
  // one to lock the private key (never leaves this device).
  async function fromPassword(handle, password) {
    const base = await s.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = label => s.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: enc.encode(`noxa-${label}:${handle}`) }, base, 256);
    const authSecret = b64(await bits('auth'));
    const lockKey = await s.importKey('raw', await bits('wrap'), 'AES-GCM', false, ['encrypt', 'decrypt']);
    return { authSecret, lockKey };
  }
  async function newIdentity(lockKey) {
    const pair = await s.generateKey(curve, true, ['deriveBits']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const wrapped = await s.encrypt({ name: 'AES-GCM', iv }, lockKey, await s.exportKey('pkcs8', pair.privateKey));
    return { publicKey: b64(await s.exportKey('raw', pair.publicKey)), wrappedKey: b64(wrapped), iv: b64(iv) };
  }
  async function unlock(lockKey, wrappedKey, iv) {
    const raw = await s.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, lockKey, unb64(wrappedKey));
    return s.importKey('pkcs8', raw, curve, false, ['deriveBits']); // cannot be exported again
  }
  // Lock the same private key with a different password or recovery code.
  async function rewrap(oldKey, wrappedKey, iv, newKey) {
    const raw = await s.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, oldKey, unb64(wrappedKey)), fresh = crypto.getRandomValues(new Uint8Array(12));
    return { wrappedKey: b64(await s.encrypt({ name: 'AES-GCM', iv: fresh }, newKey, raw)), iv: b64(fresh) };
  }
  async function chatKey(myPrivate, theirPublic, chatId) {
    const pub = await s.importKey('raw', unb64(theirPublic), curve, false, []);
    const shared = await s.deriveBits({ name: 'ECDH', public: pub }, myPrivate, 256);
    const base = await s.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    return s.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(chatId), info: enc.encode('noxa-v1') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function seal(key, text, context) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await s.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(context) }, key, enc.encode(text));
    return { ciphertext: b64(data), iv: b64(iv) };
  }
  async function open(key, ciphertext, iv, context) {
    return dec.decode(await s.decrypt({ name: 'AES-GCM', iv: unb64(iv), additionalData: enc.encode(context) }, key, unb64(ciphertext)));
  }
  async function safetyNumber(a, b) {
    const hash = new DataView(await s.digest('SHA-256', enc.encode([a, b].sort().join('|'))));
    return Array.from({ length: 6 }, (_, i) => String(hash.getUint32(i * 4) % 100000).padStart(5, '0')).join(' ');
  }
  const newKey = () => b64(crypto.getRandomValues(new Uint8Array(32)));
  const importKey = raw => s.importKey('raw', unb64(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
  // Files get their own one-time key, which travels inside the encrypted message.
  async function sealFile(bytes) {
    const key = newKey(), iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await s.encrypt({ name: 'AES-GCM', iv }, await importKey(key), bytes);
    return { data, key, iv: b64(iv) };
  }
  const openFile = async (data, key, iv) => s.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await importKey(key), data);
  return { newKey, importKey, sealFile, openFile, fromPassword, newIdentity, unlock, rewrap, chatKey, seal, open, safetyNumber };
})();
