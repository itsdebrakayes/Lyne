/**
 * Which Lyne the device talks to.
 *
 * Production unless told otherwise. A device can be pointed at another server
 * (a pilot, a test server) by a config.json in its data folder,
 * %APPDATA%\Lyne Station\config.json on Windows:
 *     { "api": "https://api.example.com/api", "site": "https://admin.example.com" }
 * and, for development, by LYNE_STATION_API / LYNE_STATION_SITE.
 *
 *   api    the API (routes/stations.js); lobby screens are served from its origin
 *   site   the admin site, which serves the kiosk at /kiosk/
 */
const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = { api: 'https://api.uselyne.com/api', site: 'https://admin.uselyne.com' };

function clean(url, fallback) {
  try {
    const u = new URL(String(url || '').trim());
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return fallback;
    return u.href.replace(/\/+$/, '');
  } catch {
    return fallback;
  }
}

function loadConfig(dataDir) {
  let file = {};
  try { file = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')); } catch { /* none: production */ }
  const api = clean(process.env.LYNE_STATION_API || file.api, DEFAULTS.api);
  const site = clean(process.env.LYNE_STATION_SITE || file.site, DEFAULTS.site);
  return { api, site, apiOrigin: new URL(api).origin, siteOrigin: new URL(site).origin };
}

module.exports = { loadConfig, DEFAULTS };
