// End-to-end browser smoke test using Microsoft Edge (same Chromium engine as Chrome).
// Usage: node scripts/browser-smoke.mjs [path-to-edge-or-chrome] [path-to-extension-folder] [native-helper-exe]
// It launches a throwaway browser profile, loads the unpacked guard, locks briefly through
// the helper, verifies redirects/open tabs/popup/unlock, then closes everything.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const helperPkg = readFileSync(path.join(ROOT, 'helper', 'FocusGuardHost.cs'), 'utf8');
const extensionId = /ExtensionId = "([a-p]{32})"/.exec(helperPkg)?.[1];
const extBase = `chrome-extension://${extensionId}/`;

function findBrowser() {
  const explicit = process.argv[2];
  if (explicit && existsSync(explicit)) return explicit;
  const candidates = [
    process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ].filter(Boolean);
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error('No Chromium browser found. Pass the browser exe path as the first argument.');
  return found;
}

function installedExtension() {
  const explicit = process.argv[3];
  if (explicit) return path.resolve(explicit);
  const local = path.join(process.env.LOCALAPPDATA || '', 'FocusMode', 'browser-extension');
  return existsSync(path.join(local, 'manifest.json')) ? local : path.join(ROOT, 'browser-extension');
}

function installedHelper() {
  const explicit = process.argv[4];
  if (explicit) return path.resolve(explicit);
  const local = path.join(process.env.LOCALAPPDATA || '', 'FocusMode');
  if (existsSync(local)) {
    const setup = path.join(local, 'setup.json');
    if (existsSync(setup)) {
      const parsed = JSON.parse(readFileSync(setup, 'utf8'));
      if (parsed.helperPath && existsSync(parsed.helperPath)) return parsed.helperPath;
    }
  }
  return path.join(ROOT, 'helper', 'focus-guard-host.exe');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, label, timeoutMs = 8000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

class Cdp {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
    this.ws = null;
  }

  async open() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket open timed out')), 5000);
      this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      this.ws.addEventListener('error', (event) => { clearTimeout(timer); reject(new Error(`CDP WebSocket error: ${event.message || 'unknown'}`)); }, { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      let message;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message}`));
      else pending.resolve(message.result);
    });
    this.ws.addEventListener('close', () => {
      for (const pending of this.pending.values()) pending.reject(new Error('CDP connection closed'));
      this.pending.clear();
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, 8000);
      this.pending.set(id, {
        method,
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Evaluation failed');
    }
    return result.result?.value;
  }

  close() {
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
  console.log(`  ok - ${message}`);
}

async function main() {
  const browserPath = findBrowser();
  const extensionDir = installedExtension();
  const helperExe = installedHelper();
  const port = await freePort();
  const profileDir = mkdtempSync(path.join(tmpdir(), 'fm-browser-profile-'));
  const dataDir = mkdtempSync(path.join(tmpdir(), 'fm-browser-data-'));
  const durationMs = 14000;
  const env = {
    ...process.env,
    FOCUS_MODE_DATA_DIR: dataDir,
    FOCUS_MODE_NO_TASK: '1',
    FOCUS_MODE_DURATION_MS: String(durationMs),
  };

  console.log(`Browser: ${browserPath}`);
  console.log(`Guard:   ${extensionDir}`);
  console.log(`Helper:  ${helperExe}`);

  mkdirSync(dataDir, { recursive: true });
  const child = spawn(browserPath, [
    `--user-data-dir=${profileDir}`,
    `--load-extension=${extensionDir}`,
    `--remote-debugging-port=${port}`,
    '--remote-allow-origins=*',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    'about:blank',
  ], { env, stdio: 'ignore', windowsHide: false });

  let browserCdp = null;
  const clients = [];
  try {
    const version = await waitFor(async () => {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      return res.ok ? res.json() : null;
    }, 'DevTools endpoint', 15000);

    const listTargets = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json());
    const swTarget = await waitFor(async () => {
      const targets = await listTargets();
      return targets.find((target) => target.type === 'service_worker' && target.url === `${extBase}background.js`);
    }, 'Focus Mode Guard service worker', 10000);

    browserCdp = new Cdp(version.webSocketDebuggerUrl);
    await browserCdp.open();

    await waitFor(() => existsSync(path.join(dataDir, 'guards', 'edge.json')) || existsSync(path.join(dataDir, 'guards', 'chrome.json')), 'guard check-in marker', 8000);
    const markerName = existsSync(path.join(dataDir, 'guards', 'edge.json')) ? 'edge.json' : 'chrome.json';
    assert(existsSync(path.join(dataDir, 'guards', markerName)), 'guard connected to the native helper and wrote its marker');

    const sw = new Cdp(swTarget.webSocketDebuggerUrl);
    clients.push(sw);
    await sw.open();
    const getStored = async () => sw.evaluate(`chrome.storage.local.get(['focusState','guardConnected','enforcedSessionId']).then((x) => JSON.stringify(x))`).then((text) => JSON.parse(text || '{}'));
    const getRules = async () => sw.evaluate(`chrome.declarativeNetRequest.getDynamicRules().then((r) => JSON.stringify(r))`).then((text) => JSON.parse(text || '[]'));
    await waitFor(async () => (await getStored()).guardConnected === true, 'guardConnected in extension storage');
    assert((await getStored()).focusState?.active === false, 'extension sees Focus Mode as off before the lock');
    assert((await getRules()).length === 0, 'no blocking rules exist while off');

    // Open the page that will be redirected when the lock starts, while it is still allowed.
    const firstPage = (await listTargets()).find((target) => target.type === 'page' && target.url === 'about:blank');
    assert(Boolean(firstPage), 'found initial page tab');
    const first = new Cdp(firstPage.webSocketDebuggerUrl);
    clients.push(first);
    await first.open();
    await first.send('Page.enable');
    await first.send('Runtime.enable');
    await first.send('Page.navigate', { url: 'https://www.youtube.com/watch?v=focus-smoke' });
    await sleep(1600);
    const beforeUrl = await first.evaluate('location.href');
    console.log(`  before lock, tab is: ${beforeUrl}`);
    assert(!beforeUrl.startsWith(extBase), 'YouTube tab is not redirected before the lock');

    // Start. The helper must be the installed one so it uses the fixed native host identity.
    const started = JSON.parse(execFileSync(helperExe, ['start'], { env, encoding: 'utf8', windowsHide: true }).trim());
    assert(started.ok && started.state.active, 'helper started an active lock');
    const endsAt = started.state.endsAt;
    const sessionId = started.state.sessionId;

    await waitFor(async () => {
      const stored = await getStored();
      return stored.focusState?.active === true && stored.focusState?.sessionId === sessionId;
    }, 'lock state pushed to the browser guard');
    assert(true, 'lock state reached the browser guard without polling');
    const rules = await waitFor(async () => {
      const current = await getRules();
      return current.length === 2 ? current : null;
    }, 'blocking rules installed');
    assert(rules.length === 2, 'two declarativeNetRequest rules installed (redirect + block)');
    assert(rules[0].action.type === 'redirect' && rules[0].action.redirect.extensionPath === '/blocked.html', 'main-frame rule redirects to the blocked page');
    assert(rules[1].action.type === 'block', 'subresource rule blocks other request types');

    // Already-open YouTube tab should be moved to the blocked page.
    await waitFor(async () => (await first.evaluate('location.href')).startsWith(`${extBase}blocked.html`), 'existing YouTube tab redirected');
    const existingUrl = await first.evaluate('location.href');
    assert(existingUrl.startsWith(`${extBase}blocked.html`), 'already-open YouTube tab was redirected immediately');
    const blockedView = await waitFor(async () => {
      const raw = await first.evaluate(`JSON.stringify({
        mode: document.getElementById('shell')?.dataset.mode || '',
        title: document.title,
        timer: document.getElementById('timer')?.textContent || '',
        heading: document.getElementById('title')?.textContent || '',
        visibleButtons: [...document.querySelectorAll('button')].filter((b) => b.offsetParent !== null).length
      })`);
      const parsed = JSON.parse(raw);
      return parsed.mode === 'active' && /^\d{2}:\d{2}:\d{2}$/.test(parsed.timer) ? parsed : null;
    }, 'blocked page active view', 5000);
    assert(blockedView.mode === 'active', 'blocked page is in active mode');
    assert(/^\d{2}:\d{2}:\d{2}$/.test(blockedView.timer), 'blocked page shows a live countdown');
    assert(blockedView.visibleButtons === 0, 'blocked page offers no visible off button');

    // New navigations to all four services (and short-link domains) are redirected.
    const openTab = async (url) => {
      const response = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
      const target = await response.json();
      const client = new Cdp(target.webSocketDebuggerUrl);
      clients.push(client);
      await client.open();
      await client.send('Runtime.enable');
      return { target, client };
    };

    for (const url of [
      'https://www.instagram.com/',
      'https://www.youtube.com/',
      'https://www.reddit.com/',
      'https://www.linkedin.com/feed/',
      'https://youtu.be/focus-smoke',
    ]) {
      const { target, client } = await openTab(url);
      const landed = await waitFor(async () => {
        const href = await client.evaluate('location.href').catch(() => '');
        return href.startsWith(`${extBase}blocked.html`) ? href : null;
      }, `redirect of ${url}`, 6000);
      assert(landed.startsWith(`${extBase}blocked.html`), `${new URL(url).hostname} redirected to the blocked page`);
      await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => undefined);
    }

    // A non-blocked site must not be sent to the blocked page.
    {
      const { target, client } = await openTab('https://example.com/');
      await sleep(1300);
      const href = await client.evaluate('location.href').catch(() => '');
      assert(!href.startsWith(`${extBase}blocked.html`), 'example.com is not blocked');
      await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => undefined);
    }

    // The popup is read-only and shows the countdown.
    {
      const { target, client } = await openTab(`${extBase}popup.html`);
      const popup = await waitFor(async () => {
        const raw = await client.evaluate(`JSON.stringify({
          mode: document.getElementById('app')?.dataset.mode || '',
          count: document.getElementById('count')?.textContent || '',
          buttons: document.querySelectorAll('button, input, select, a').length,
          note: document.querySelector('.view-active .quiet')?.textContent || ''
        })`);
        const parsed = JSON.parse(raw);
        return parsed.mode === 'active' && /^\d{2}:\d{2}:\d{2}$/.test(parsed.count) ? parsed : null;
      }, 'popup active view', 5000);
      assert(popup.mode === 'active', 'popup shows the active lock');
      assert(/^\d{2}:\d{2}:\d{2}$/.test(popup.count), 'popup shows the remaining time');
      assert(popup.buttons === 0, 'popup has no controls to turn the lock off');
      await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => undefined);
    }

    // Wait for the helper/browser guards to finish the lock on time.
    const waitMs = Math.max(0, endsAt - Date.now()) + 1800;
    console.log(`  waiting ${Math.ceil(waitMs / 1000)}s for the lock to end...`);
    await sleep(waitMs);
    await waitFor(async () => (await getStored()).focusState?.active === false, 'lock completion pushed to guard', 6000);
    assert(true, 'lock completed on time and the guard saw the unlocked state');
    await waitFor(async () => (await getRules()).length === 0, 'blocking rules removed', 4000);
    assert((await getRules()).length === 0, 'blocking rules were removed at the end');
    await waitFor(async () => (await first.evaluate('document.getElementById("shell").dataset.mode').catch(() => '')) === 'complete', 'blocked page showing completion', 4000);
    assert(true, 'blocked tab now says Focus Mode is complete');

    {
      const { target, client } = await openTab('https://www.youtube.com/');
      await sleep(1400);
      const href = await client.evaluate('location.href').catch(() => '');
      assert(!href.startsWith(`${extBase}blocked.html`), 'YouTube is reachable again after completion (no stale block)');
      await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => undefined);
    }

    console.log('Browser smoke test passed.');
  } finally {
    for (const client of clients) client.close();
    if (browserCdp) {
      try { await browserCdp.send('Browser.close'); } catch { /* ignore */ }
      browserCdp.close();
    }
    await sleep(500);
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* already closed */ }
    await sleep(300);
    try { rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* browser may still hold a file */ }
    try { rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
  }
}

main().catch((error) => {
  console.error(error.stack || error.message || String(error));
  process.exitCode = 1;
});
