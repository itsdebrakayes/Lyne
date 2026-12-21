/**
 * Lyne Station: turns a Windows PC into a Lyne kiosk, or the PC behind a lobby
 * TV into its Now Calling screen. Installing and pairing: docs/STATION_INSTALL.md.
 *
 * One window, full screen and locked. flow.js decides what it shows: this
 * app's own screens (screens/station.html: a pairing code, reconnecting, a
 * message), the kiosk (the admin site's /kiosk/, apps/mobile's web build), or
 * a lobby screen (the API's /display/<link>). The kiosk is handed the device's
 * token by preload.js; nothing else ever sees it.
 *
 * It starts when Windows signs in (and every five minutes if it is not running:
 * build/installer.nsh), keeps the display awake, speaks without a tap, and
 * reloads a page that fails, returns an error or whose process dies.
 * Nobody at the device can close it or change what it shows: a manager unpairs
 * it in Lyne Admin, and only on the pairing screen does Ctrl+Alt+Shift+Q close it.
 */
const { app, BrowserWindow, ipcMain, net, powerSaveBlocker, safeStorage, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('./config');
const { tokenStore } = require('./tokenStore');
const { createFlow } = require('./flow');

/* A lobby TV says each call aloud with nobody there to tap it first. */
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const WINDOWED = process.env.LYNE_STATION_WINDOWED === '1';
const LOCAL_PAGE = path.join(__dirname, 'screens', 'station.html');

let win = null;
let flow = null;
let config = null;
let quitting = false;
let localState = null;
let onLocalPage = false;

function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  try {
    const file = path.join(app.getPath('userData'), 'station.log');
    if (fs.existsSync(file) && fs.statSync(file).size > 1_000_000) fs.renameSync(file, `${file}.1`);
    fs.appendFileSync(file, line);
  } catch { /* logging never stops the device */ }
  if (!app.isPackaged) process.stdout.write(line);
}

process.on('uncaughtException', (err) => {
  log(`crashed: ${err.stack || err.message}`);
  app.relaunch();
  app.exit(1);
});

async function http(method, url, { body, token } = {}) {
  try {
    const res = await net.fetch(url, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Station ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    let json = null;
    try { json = await res.json(); } catch { /* not JSON */ }
    return { status: res.status, body: json };
  } catch (err) {
    return { status: 0, body: null, error: err.message };
  }
}

function showLocal(state) {
  localState = state;
  if (onLocalPage) win.webContents.send('station:state', state);
  else win.loadFile(LOCAL_PAGE);
}

function openPage(target) {
  win.loadURL(target.url);
}

const isLocal = (url) => url.startsWith('file:');

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    kiosk: !WINDOWED,
    fullscreen: !WINDOWED,
    autoHideMenuBar: true,
    backgroundColor: '#0C1B40',
    title: 'Lyne Station',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      devTools: WINDOWED,
      spellcheck: false,
    },
  });
  win.setMenu(null);

  const wc = win.webContents;
  wc.setVisualZoomLevelLimits(1, 1);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-attach-webview', (e) => e.preventDefault());
  /* Only within the page being shown: a link elsewhere goes nowhere. */
  wc.on('will-navigate', (e, url) => {
    const shown = flow.current();
    const allowed = isLocal(url) ? isLocal(wc.getURL()) : shown && new URL(url).origin === new URL(shown.url).origin;
    if (!allowed) e.preventDefault();
  });
  wc.on('did-navigate', (_e, url, status) => {
    onLocalPage = isLocal(url);
    if (!onLocalPage && status >= 400) flow.pageFailed(`HTTP ${status}`);
  });
  wc.on('did-finish-load', () => {
    if (onLocalPage && localState) wc.send('station:state', localState);
    /* A TV has no pointer; a pointer left in the middle of the screen is noise. */
    if (!onLocalPage && flow.current()?.kind === 'screen') wc.insertCSS('* { cursor: none !important; }');
  });
  wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || isLocal(url)) return;
    flow.pageFailed(`${description} (${code})`);
  });
  wc.on('render-process-gone', (_e, details) => flow.pageFailed(`page process ${details.reason}`));
  wc.on('unresponsive', () => flow.pageFailed('page stopped responding'));
  wc.on('before-input-event', (e, input) => {
    const key = String(input.key || '').toLowerCase();
    if (input.type !== 'keyDown') return;
    if (input.control && input.alt && input.shift && key === 'q') {
      e.preventDefault();
      if (!flow.isPaired()) { quitting = true; app.quit(); } else log('close refused: the device is paired');
      return;
    }
    if (WINDOWED) return;
    const blocked = key === 'f5' || key === 'f11' || key === 'f12'
      || ((input.control || input.meta) && ['r', 'w', 'q', 'n', 't', 'p', '+', '-', '=', '0'].includes(key))
      || (input.alt && key === 'f4');
    if (blocked) e.preventDefault();
  });
  win.on('close', (e) => { if (!quitting && !WINDOWED) e.preventDefault(); });
}

ipcMain.on('station:bridge', (e) => {
  const shown = flow?.current();
  const frame = e.senderFrame;
  const kioskHere = shown?.kind === 'kiosk' && frame && frame === win?.webContents.mainFrame
    && frame.origin === config.siteOrigin && new URL(shown.url).origin === config.siteOrigin;
  e.returnValue = kioskHere && flow.token() ? { token: flow.token(), version: app.getVersion() } : null;
});
ipcMain.on('station:unpaired', (e) => {
  if (e.senderFrame?.origin === config.siteOrigin) flow.checkNow();
});
ipcMain.on('station:ui-ready', (e) => {
  if (e.sender === win?.webContents && localState) e.sender.send('station:state', localState);
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win && !win.isVisible()) win.show(); });
  app.whenReady().then(() => {
    config = loadConfig(app.getPath('userData'));
    log(`starting ${app.getVersion()} against ${config.api}`);
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: true });
    powerSaveBlocker.start('prevent-display-sleep');
    createWindow();
    flow = createFlow({
      config,
      http,
      store: tokenStore(app.getPath('userData'), safeStorage),
      ui: showLocal,
      open: openPage,
      log,
      version: app.getVersion(),
      platform: `${process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux'} ${process.getSystemVersion()}`.slice(0, 40),
    });
    flow.start();
  });
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => app.quit());
}
