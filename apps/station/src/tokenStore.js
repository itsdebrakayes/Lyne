/**
 * The device's token, kept encrypted by the operating system (Windows DPAPI,
 * the macOS Keychain) in the app's data folder, so another account on the
 * machine cannot read it. Stored with the API it was issued by: pointed at a
 * different server, the device pairs again rather than sending this token there.
 */
const fs = require('node:fs');
const path = require('node:path');

function tokenStore(dataDir, safeStorage) {
  const file = path.join(dataDir, 'station.bin');
  return {
    load(api) {
      try {
        const raw = fs.readFileSync(file);
        const text = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8');
        const saved = JSON.parse(text);
        return saved.api === api && /^[A-Za-z0-9_-]{43}$/.test(saved.token) ? saved.token : null;
      } catch {
        return null;
      }
    },
    save(api, token) {
      const text = JSON.stringify({ api, token });
      const data = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : Buffer.from(text, 'utf8');
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, data, { mode: 0o600 });
    },
    clear() {
      try { fs.unlinkSync(file); } catch { /* already gone */ }
    },
  };
}

module.exports = { tokenStore };
