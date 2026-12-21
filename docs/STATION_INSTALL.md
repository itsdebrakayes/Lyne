# Lyne Station: setting up a kiosk or a lobby screen

**Created:** 21 December 2026

Lyne Station is a small Windows app (`apps/station`) that turns a PC into one of two things:

- **a kiosk**: the self check-in screen at the entrance (a touch screen, or a monitor with a touch overlay);
- **a lobby screen**: the Now Calling board on a TV, run by the PC behind it. It reads each call aloud.

Nobody types a password on the device. It shows a six-letter code; a manager enters the code in
Lyne Admin and chooses what the device is for. From then on the device holds its own key, which
the manager can withdraw at any time from Admin. It never holds a staff member's sign-in.

---

## 1. What you need

| | Kiosk | Lobby screen |
|---|---|---|
| Computer | Windows 10 or 11 PC: a kiosk with a PC built in, or a mini PC behind a touch monitor | Any Windows 10 or 11 mini PC (or a stick PC) on the TV's HDMI |
| Screen | Touch screen, upright or on its side | TV or monitor, sound on (the calls are spoken) |
| Network | Wired is best; Wi-Fi works | Same |
| Network rules | Outgoing HTTPS (port 443) to `api.uselyne.com` and `admin.uselyne.com`. Nothing incoming. | Outgoing HTTPS to `api.uselyne.com` |
| Printer | None. Printing tickets is not built (see `docs/KIOSK_HARDWARE.md`). | — |

---

## 2. Prepare the PC (once, before the day)

These are Windows settings, not Lyne ones. Each one is there so the device comes back by itself
after a power cut and nothing covers the screen.

1. **A Windows account just for this device**, a standard (not administrator) local account,
   for example `lyne-kiosk`.
2. **Sign in to it automatically** when the PC starts. Windows 11: Settings → Accounts →
   Sign-in options, turn off "For improved security, only allow Windows Hello sign-in", then run
   `netplwiz`, untick "Users must enter a user name and password", and enter the account's
   password once. (Sysinternals Autologon does the same.)
3. **Start after a power cut.** In the PC's firmware (BIOS/UEFI) set "Restore on AC power loss"
   (also called "AC Recovery" or "After Power Failure") to **Power On**.
4. **Never sleep.** Settings → System → Power: screen and sleep to **Never**. (Lyne Station
   also keeps the display awake while it runs.)
5. **Quiet.** Settings → System → Notifications off; Focus on. Settings → Windows Update →
   Active hours: the hours the building is open, so updates restart it at night.
6. **Kiosk only:** Settings → Bluetooth & devices → Touch: turn off three- and four-finger touch
   gestures, so a swipe cannot switch away. Set the display orientation the screen is mounted in.
7. **Lobby screen only:** set the TV as the only display, sound to the TV's speakers, volume up.

---

## 3. Put the installer on the thumb drive

The installer is one file, `Lyne-Station-Setup-<version>.exe` (about 100 MB). Build it on a Mac
or PC with Node 20:

```bash
npm --prefix apps/station ci
npm --prefix apps/station run package:win:signed
```

It lands in `apps/station/release/`. Copy it to the thumb drive.

`package:win:signed` signs it with the same certificate and the same script as Lyne Admin
(`apps/admin-desktop/electron/sign-windows.js`, see `docs/launch/desktop-signing.md`). Until that
certificate exists, build with `npm --prefix apps/station run package:win` instead: the installer
is then unsigned, and Windows shows **"Windows protected your PC"** the first time. Click
**More info**, then **Run anyway**.

---

## 4. Install and pair

1. Signed in as the device's account, plug in the thumb drive and double-click the installer.
   It installs for that account only (no administrator password) and starts Lyne Station.
2. The screen shows **Pair This Device** and a code such as `QRD-CTK`. The code changes every
   15 minutes; a new one appears by itself.
3. A manager (or an executive), on any computer: **Lyne Admin → Settings → Kiosks And Screens**.
   Type the code, choose **Kiosk** or **Lobby Screen** (and which lobby screen), give it a name
   such as "Front Hall Kiosk", and press **Pair Device**.
4. Within about three seconds the device opens the kiosk, or the Now Calling screen. Remove the
   thumb drive.

A kiosk is paired to the manager's location (an executive picks the location). A lobby screen
shows the lobby screen chosen in Settings → Lobby Screens, which already belongs to a location.

---

## 5. What it does by itself

- Starts when Windows signs in. Every five minutes Windows starts it again if it is not running,
  so a crash brings it back within five minutes.
- Full screen. There is no close button, the keyboard shortcuts that close, reload or zoom do
  nothing, and links never leave the kiosk or the lobby screen.
- If the network drops, it shows **Reconnecting** (with no Lyne page half-loaded behind it) and
  goes back to the kiosk or the screen within half a minute of Lyne answering again.
- If the page itself crashes or hangs, it reloads it.
- Every minute it asks Lyne what it should be showing, so a change in Admin reaches it within a
  minute.
- A lobby screen speaks each call without anyone touching it, and hides the mouse pointer.
- It writes a short log: `%APPDATA%\Lyne Station\station.log`.

---

## 6. Changing or retiring a device

Everything is done from **Lyne Admin → Settings → Kiosks And Screens**, never at the device.

- **Show something else, or move it:** press **Unpair** on the device's row. Within a minute the
  device forgets its key and shows a new code; pair it again with the new choice.
- **Lost or stolen device:** Unpair it. Its key stops working within 30 seconds.
- **A lobby screen switched off** in Settings → Lobby Screens: the TV says *This Screen Is
  Switched Off* until it is switched back on.
- **Updating Lyne Station:** run the newer installer on the device. It keeps its pairing. (There
  is no automatic update yet.)
- **Closing it for maintenance:** only while it shows a pairing code (so unpair it first), press
  **Ctrl + Alt + Shift + Q**. It comes back at the next sign-in, or within five minutes. To remove
  it for good: Windows Settings → Apps → Lyne Station → Uninstall.

---

## 7. If something is wrong

| The screen says | Meaning | Do |
|---|---|---|
| **Pair This Device** | Not paired, or unpaired in Admin | Pair it (section 4) |
| **Pair This Device** with "Not connected to the network" | The device cannot reach Lyne | Check the cable or Wi-Fi, and that the network allows HTTPS to the two addresses in section 1 |
| **Reconnecting** | It was paired and lost Lyne | Same as above. It recovers by itself |
| **This Screen Is Switched Off** | The lobby screen was switched off in Admin | Switch it on in Settings → Lobby Screens |
| **This device is not a kiosk** | The kiosk page found the device paired as something else | Unpair it in Admin and pair it as a Kiosk |

---

## 8. Pointing a device at another Lyne

A device talks to `api.uselyne.com` unless told otherwise. For a pilot or test server, put a
`config.json` in `%APPDATA%\Lyne Station\` before pairing:

```json
{ "api": "https://api.example.com/api", "site": "https://admin.example.com" }
```

A device never sends its key to a server other than the one that issued it: pointed somewhere
new, it asks for a new code.

---

## 9. How it works (for the next developer)

- **Pairing** (`apps/backend/src/routes/stations.js`, migration `064_stations.sql`):
  `POST /api/stations/pair` gives the device a code and a private secret; the device asks
  `POST /api/stations/pair/collect` with the secret every three seconds; a manager's
  `POST /api/stations/claim` attaches the code to a location; the next collect hands the device
  its key once. Only a hash of the key is stored. `DELETE /api/stations/:id` unpairs.
- **The key** goes in `Authorization: Station <key>`. A kiosk key acts as that location's
  Information Desk (`kiosk_clerk`), and nothing more; a lobby-screen key can only ask
  `GET /api/stations/me`, which answers with the screen's own `/display/<link>`. Pairing and
  unpairing are in the audit log with the manager who did it; a ticket a kiosk issues is marked
  as a kiosk ticket, and any audited route a device key reaches is recorded as that device
  (`actor_type` `station`).
- **The app** (`apps/station`): `src/flow.js` decides what to show (tested in `test/flow.test.js`),
  `src/main.js` runs the window, `src/preload.js` hands the key to the kiosk page alone,
  `src/tokenStore.js` keeps the key encrypted by Windows (DPAPI).
- **The kiosk page** is the phone app's kiosk built for the web (`apps/mobile/App.web.tsx`),
  published by `deploy/deploy.sh` at `admin.uselyne.com/kiosk/`. Opened in an ordinary browser,
  it says it needs Lyne Station.

**Tested:** the device flow by `npm --prefix apps/station test`; pairing, permissions and
unpairing by `apps/backend/test/db/stations.db.test.js`; the app walked on macOS in a window
against a local API on 21 December 2026, paired as a kiosk and as a lobby screen and unpaired
from Admin's Kiosks And Screens card. **Not yet tested:** the Windows installer on a real Windows PC (it builds
on a Mac; it has not been run), the watchdog task, and a touch kiosk end to end.
