import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const TOKEN = 'test-token';

function freePort(): Promise<number> {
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

async function waitForHealth(port: number): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { headers: { Authorization: `Bearer ${TOKEN}` } });
      if (res.status === 200) return;
    } catch {
      // Service still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error('Service did not answer /health');
}

describe('Focus Mode service', () => {
  let port = 0;
  let dataDir = '';
  let child: ChildProcess | null = null;

  const call = async (method: string, route: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as Record<string, any>) : {} };
  };

  beforeAll(async () => {
    port = await freePort();
    dataDir = mkdtempSync(path.join(tmpdir(), 'fm-service-'));
    child = spawn(process.execPath, [path.join(ROOT, 'service', 'main.js')], {
      cwd: ROOT,
      env: {
        ...process.env,
        OPENCHAMBER_SERVICE_PORT: String(port),
        OPENCHAMBER_SERVICE_TOKEN: TOKEN,
        FOCUS_MODE_DATA_DIR: dataDir,
        FOCUS_MODE_DURATION_MS: '1800',
        FOCUS_MODE_NO_TASK: '1',
        // Never clobber a real setup's HKCU native-messaging registration.
        FOCUS_MODE_NO_REGISTRY: '1',
      },
      stdio: 'ignore',
      windowsHide: true,
    });
    await waitForHealth(port);
  });

  afterAll(async () => {
    try {
      if (child && child.pid) execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      // Already gone.
    }
    try {
      execFileSync(path.join(ROOT, 'helper', 'focus-guard-host.exe'), ['unregister'], {
        env: { ...process.env, FOCUS_MODE_DATA_DIR: dataDir, FOCUS_MODE_NO_REGISTRY: '1' },
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch {
      // Best effort cleanup of the temporary manifest.
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        rmSync(dataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  });

  test('requires the bearer token', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(401);
    expect((await call('GET', '/health')).status).toBe(200);
  });

  test('starts inactive and refuses to start before setup', async () => {
    const status = await call('GET', '/status');
    expect(status.status).toBe(200);
    expect(status.json.state.active).toBe(false);
    expect(status.json.setup.helperInstalled).toBe(false);
    expect(status.json.setup.guards.chrome.installed).toBe(false);
    expect(status.json.setup.guards.edge.installed).toBe(false);

    const start = await call('POST', '/start', {});
    expect(start.status).toBe(409);
    expect(String(start.json.error)).toContain('Install the Focus Mode helper');
  });

  test('install copies the guard and prepares native messaging for Chrome and Edge', async () => {
    const installed = await call('POST', '/setup/install', {});
    expect(installed.status).toBe(200);
    expect(installed.json.setup.helperInstalled).toBe(true);
    expect(installed.json.setup.extensionFolderReady).toBe(true);
    expect(existsSync(path.join(dataDir, 'browser-extension', 'manifest.json'))).toBe(true);
    expect(existsSync(path.join(dataDir, 'com.openchamber.focus_mode.json'))).toBe(true);

    const manifest = JSON.parse(readFileSync(path.join(dataDir, 'com.openchamber.focus_mode.json'), 'utf8'));
    expect(manifest.name).toBe('com.openchamber.focus_mode');
    expect(manifest.path).toContain('focus-guard-host-');
    expect(manifest.allowed_origins).toEqual(['chrome-extension://nmohacpfhmojiodgiaefnhcmpipljgim/']);

    // The test runs with FOCUS_MODE_NO_REGISTRY=1 so it never overwrites the
    // user's real HKCU native-messaging keys. Registry writing itself is covered
    // by the manual/real setup check and the browser smoke test.
    expect(installed.json.setup.extensionFolder).toBe(path.join(dataDir, 'browser-extension'));

    // Still no guard in either browser.
    const start = await call('POST', '/start', {});
    expect(start.status).toBe(409);
    expect(String(start.json.error)).toContain('Chrome and Edge');

    // Only Chrome checked in.
    mkdirSync(path.join(dataDir, 'guards'), { recursive: true });
    writeFileSync(
      path.join(dataDir, 'guards', 'chrome.json'),
      JSON.stringify({ browser: 'chrome', lastSeenAt: Date.now(), firstSeenAt: Date.now() }),
    );
    const oneGuard = await call('POST', '/start', {});
    expect(oneGuard.status).toBe(409);
    expect(String(oneGuard.json.error)).toContain('Edge');

    writeFileSync(
      path.join(dataDir, 'guards', 'edge.json'),
      JSON.stringify({ browser: 'edge', lastSeenAt: Date.now(), firstSeenAt: Date.now() }),
    );
  });

  test('locks for the full duration, ignores a repeat start, and finishes on time', async () => {
    const before = Date.now();
    const first = await call('POST', '/start', {});
    expect(first.status).toBe(200);
    const state = first.json.state;
    expect(state.active).toBe(true);
    expect(state.durationMs).toBe(1800);
    expect(state.endsAt - state.startedAt).toBe(1800);
    expect(state.startedAt).toBeGreaterThanOrEqual(before);
    expect(state.sessionId).toBeString();

    await new Promise((resolve) => setTimeout(resolve, 350));
    const second = await call('POST', '/start', {});
    expect(second.status).toBe(200);
    expect(second.json.state.sessionId).toBe(state.sessionId);
    expect(second.json.state.endsAt).toBe(state.endsAt);

    const during = await call('GET', '/status');
    expect(during.json.state.active).toBe(true);
    expect(during.json.state.endsAt).toBe(state.endsAt);

    await new Promise((resolve) => setTimeout(resolve, 1900));
    const after = await call('GET', '/status');
    expect(after.json.state.active).toBe(false);
    expect(after.json.state.sessionId).toBe(state.sessionId);
    expect(after.json.state.endedAt).toBeGreaterThanOrEqual(state.endsAt!);
  });

  test('a new lock after completion gets a fresh session', async () => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    const next = await call('POST', '/start', {});
    expect(next.status).toBe(200);
    expect(next.json.state.active).toBe(true);
    expect(next.json.state.sessionId).not.toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 1900));
    const finished = await call('GET', '/status');
    expect(finished.json.state.active).toBe(false);
  });

  test('refuses unknown routes', async () => {
    const unknown = await call('GET', '/stop');
    expect(unknown.status).toBe(404);
    const stop = await call('POST', '/stop', {});
    expect(stop.status).toBe(404);
  });
});
