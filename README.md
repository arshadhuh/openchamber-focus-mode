# Focus Mode

An OpenChamber extension that locks **Instagram, YouTube, Reddit and LinkedIn** in **Chrome and Edge** for 4 straight hours. Once a lock starts there is no switch to turn it off. The Work Status strip shows the remaining time until it ends.

Nothing else on the computer is touched: no hosts file edits, no firewall rules, no DNS or proxy changes. Other browsers and apps are unaffected.

## Screenshots

**Work Status → Focus Mode**

| Locked | Off and ready |
| --- | --- |
| ![Focus lock active in the Work Status panel with the remaining time, end time and guarded browsers](docs/screenshots/work-status-locked.png) | ![Focus Mode off in the Work Status panel with the Start 4 hours button](docs/screenshots/work-status-ready.png) |
| Live countdown, end time and guarded browsers; no stop, pause or reset. | **Start 4 hours** is the only switch. |

**Blocked page** — shown instead of a blocked site while a lock is active, then once the timer reaches zero:

![Blocked page with the remaining time, end time and blocked sites](docs/screenshots/blocked-page.png)

![Blocked page after the lock ends, saying You're free to browse](docs/screenshots/blocked-complete.png)

**Browser guard popup**

| Locked | Off |
| --- | --- |
| ![Focus Mode Guard popup while locked, showing the remaining time, Guarded in Edge and the blocked sites](docs/screenshots/guard-popup.png) | ![Focus Mode Guard popup when off, saying Focus Mode is off](docs/screenshots/guard-popup-off.png) |

**Setup checklist** — helper installed, Chrome ready, Edge still waiting:

<img src="docs/screenshots/work-status-setup.png" width="460" alt="Finish browser guard setup in the Work Status panel: helper installed, Chrome ready, Edge waiting with a Copy guard folder path button">

## Requirements

- Windows 10 or 11
- Google Chrome and/or Microsoft Edge (current versions)
- OpenChamber 2.11.0 or newer
- No administrator rights and no extra runtime: the helper uses the .NET Framework already included with Windows

## Install

1. Add this folder as an OpenChamber extension and approve its local service (`focus-guard-host.exe` and `schtasks.exe` are listed because the helper starts itself and registers one Windows task for the end time).
2. Open the **Work Status** panel in a chat and find the **Focus Mode** section.
3. Click **Install helper**. This copies the guard and helper to `%LOCALAPPDATA%\FocusMode` and registers the native-messaging host for Chrome and Edge (HKCU only).
4. Load the guard folder in each browser you use:
   - Chrome: open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, choose `%LOCALAPPDATA%\FocusMode\browser-extension`.
   - Edge: open `edge://extensions`, enable **Developer mode** (or **Allow extensions from other stores**, depending on Edge version), click **Load unpacked**, choose the same folder.
   - Repeat in **every Chrome and Edge profile** you use.
   - If you use private windows, open the guard's details in each browser and allow it in **Incognito** (Chrome) or **InPrivate** (Edge).
5. The strip checks both browsers off as soon as their guards connect (usually within a second or two).
6. Click **Start 4 hours**, then confirm. That is the only switch.

## What you will see

- **Work Status → Focus Mode strip**
  - Off and ready: a short explanation and **Start 4 hours**. Starting asks once to confirm.
  - Locked: a live `HH:MM:SS` countdown, a progress bar, end time, blocked sites and guarded browsers. No stop, pause, cancel or reset control. Starting again does nothing and never extends or shortens the timer.
  - Setup: a short checklist for the helper, Chrome and Edge.
- **Browser guard popup** (toolbar icon): read-only countdown when locked, "Focus Mode is off" otherwise. No toggle.
- **Blocked page**: a full-page countdown shown instead of a blocked site. When the timer ends it changes to "Focus complete" and blocking is removed. No bypass link.
- **Badge**: `ON` while a lock is active.

## Blocked sites

Blocking applies to the domain and all of its subdomains:

| Service | Domains |
| --- | --- |
| Instagram | `instagram.com`, `instagr.am` |
| YouTube | `youtube.com`, `youtu.be`, `youtube-nocookie.com` |
| Reddit | `reddit.com`, `redd.it` |
| LinkedIn | `linkedin.com`, `lnkd.in` |

Main-frame navigations redirect to the guard's blocked page; subresources (scripts, media, frames, XHR, etc.) are blocked. Tabs already open on a blocked site are redirected immediately when the lock starts.

## How it stays light

- Blocking is done by the browser's own `declarativeNetRequest` engine using two rules. Rules are installed when a lock starts and removed when it ends.
- There is no polling loop, no websocket, no local server running in the background and no OpenChamber service kept alive. The OpenChamber service starts on demand when the strip asks for status and stops again after its idle window.
- While Chrome or Edge is open, its guard service worker and a tiny windowless helper process (about 22 KB on disk) stay connected over native messaging and sleep on events. That connection is what makes a lock start in both browsers immediately, with zero CPU polling. Closing a browser closes both processes. If a browser is closed when a lock starts, the guard applies the lock as soon as that browser opens again.
- The strip's countdown ticks once a second only while the section is mounted and draws no network traffic per tick. It resyncs with the service once a minute while locked.
- The helper registers one one-shot Windows Task Scheduler entry (`OpenChamber Focus Mode End`) for the exact end time. It runs `focus-guard-host.exe finalize` once and removes itself. Browser guards also have a local end-time check and their own finalize timeout as backup, so the lock ends even if OpenChamber is closed, the scheduled task is missing, or a browser restarts.

## Reliability and limits

- **No off switch, not tamper-proof.** This is a commitment device. Anyone with access to the browser's extensions page can disable or remove Focus Mode Guard, edit files under `%LOCALAPPDATA%\FocusMode`, run the helper manually, or change the Windows clock. It is not a security sandbox or parental control.
- **Only Chrome and Edge are covered, and only profiles where the guard is loaded and enabled.** Chrome's command-line `--load-extension` is disabled in branded Chrome 137+, so load it once from `chrome://extensions`; it persists across restarts. Edge accepts the same unpacked folder.
- **Private windows** are covered only when the guard is allowed in Incognito / InPrivate in that browser.
- **Timing** is wall-clock based. Sleep, hibernation, closing OpenChamber and rebooting do not pause the timer. Moving the system clock changes wall-clock remaining time.
- **Closed browsers** catch up when they next open: their guard connects, receives the active state and applies the rules; tabs that restore on blocked sites are sent to the blocked page.
- **Windows only.** On other platforms the strip explains that it needs Windows and Start stays unavailable.

## Where things live

| What | Location |
| --- | --- |
| Extension package | this folder |
| State, guard folder, helper | `%LOCALAPPDATA%\FocusMode` |
| `state.json` | fixed lock: `active`, `startedAt`, `endsAt`, `endedAt`, `durationMs`, `sessionId` |
| Guard check-in markers | `%LOCALAPPDATA%\FocusMode\guards\chrome.json`, `edge.json` |
| Native-messaging manifests | `%LOCALAPPDATA%\FocusMode\com.openchamber.focus_mode.json` + HKCU keys under `Software\Google\Chrome\NativeMessagingHosts` and `Software\Microsoft\Edge\NativeMessagingHosts` |
| Scheduled task | `OpenChamber Focus Mode End` (one-shot, current user, no admin) |
| Browser guard identity | fixed extension ID `nmohacpfhmojiodgiaefnhcmpipljgim` |

### Removing

1. Make sure no lock is active.
2. Remove **Focus Mode Guard** from Chrome and Edge (all profiles).
3. Delete the HKCU keys `Software\Google\Chrome\NativeMessagingHosts\com.openchamber.focus_mode` and `Software\Microsoft\Edge\NativeMessagingHosts\com.openchamber.focus_mode`.
4. Delete `%LOCALAPPDATA%\FocusMode`.
5. Remove the scheduled task if present: `schtasks /Delete /TN "OpenChamber Focus Mode End" /F`.
6. Remove Focus Mode from OpenChamber Settings → Extensions.

## Development

```sh
bun install
bun run build          # compiles helper exe + status/main.js + service/main.js
bun run typecheck
bun test               # service HTTP tests, helper native-messaging tests, manifest checks
bunx openchamber-guest-check
node scripts/browser-smoke.mjs   # optional: real Edge profile, redirects, popup, end-to-end unlock
```

The build uses the .NET Framework `csc.exe` included with Windows to compile `helper/FocusGuardHost.cs` into `helper/focus-guard-host.exe`. The three built artifacts (`helper/focus-guard-host.exe`, `status/main.js`, `service/main.js`) are committed, because OpenChamber installs the package without building.

### Layout

- `status/` — Work Status strip page and built bundle
- `src/status/` — strip source
- `src/service/` — local service source, manages state/setup/start through the helper
- `service/main.js` — built service bundle
- `helper/FocusGuardHost.cs` — helper: lock state, Windows task, native-messaging host, guard markers
- `browser-extension/` — Manifest V3 guard loaded in Chrome and Edge (`background.js`, `popup.*`, `blocked.*`, `shared.js`, generated icons)
- `scripts/build.ts` — builds helper and bundles
- `scripts/browser-smoke.mjs` — real-browser end-to-end check (uses Edge by default on this machine)
- `test/` — automated tests
