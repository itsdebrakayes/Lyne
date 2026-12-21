/**
 * The one bridge between a page and Lyne Station.
 *
 *   this app's own screens (file:)   stationUi: the state to draw
 *   the kiosk                         lyneStation: the device token, which main.js
 *                                     hands only to the kiosk's own origin, in the
 *                                     top frame (apps/mobile/src/lib/station.ts)
 *   anything else                     nothing
 */
const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('stationUi', {
    onState: (draw) => ipcRenderer.on('station:state', (_event, state) => draw(state)),
    ready: () => ipcRenderer.send('station:ui-ready'),
  });
} else {
  const bridge = ipcRenderer.sendSync('station:bridge');
  if (bridge) {
    contextBridge.exposeInMainWorld('lyneStation', {
      token: bridge.token,
      version: bridge.version,
      unpaired: () => ipcRenderer.send('station:unpaired'),
    });
  }
}
