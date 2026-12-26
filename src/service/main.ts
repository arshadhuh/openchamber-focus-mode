import http from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type FocusState = {
  version: 1;
  active: boolean;
  startedAt: number | null;
  endsAt: number | null;
  endedAt: number | null;
  durationMs: number;
  sessionId: string | null;
};

type GuardInfo = { installed: boolean; lastSeenAt: number | null };

type SetupInfo = {
  platformSupported: boolean;
  helperInstalled: boolean;
  extensionFolder: string;
  extensionFolderReady: boolean;
  guards: { chrome: GuardInfo; edge: GuardInfo };
};

type InstalledSetup = {
  version: 1;
  installedAt: number;
  helperPath: string;
  extensionId: string;
};

type HelperResult = {
  ok: boolean;
  error?: string;
  changed?: boolean;
  state?: unknown;
  scheduledTask?: boolean;
  scheduleError?: string;
  manifestPath?: string;
  extensionId?: string;
};

const SERVICE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = path.resolve(SERVICE_DIR, '..');
const DEFAULT_DURATION_MS = 4 * 60 * 60 * 1000;
const EXTENSION_ID = 'nmohacpfhmojiodgiaefnhcmpipljgim';
const NATIVE_HOST_NAME = 'com.openchamber.focus_mode';

const DATA_DIR = process.env.FOCUS_MODE_DATA_DIR?.trim()
  ? path.resolve(process.env.FOCUS_MODE_DATA_DIR.trim())
  : path.join(process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local'), 'FocusMode');

const HELPER_SOURCE = path.join(PACKAGE_DIR, 'helper', 'focus-guard-host.exe');
const HELPER_SOURCE_CODE = path.join(PACKAGE_DIR, 'helper', 'FocusGuardHost.cs');
const EXTENSION_SOURCE = path.join(PACKAGE_DIR, 'browser-extension');
const EXTENSION_FOLDER = path.join(DATA_DIR, 'browser-extension');
const SETUP_FILE = path.join(DATA_DIR, 'setup.json');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const NATIVE_MANIFEST = path.join(DATA_DIR, `${NATIVE_HOST_NAME}.json`);
const GUARDS_DIR = path.join(DATA_DIR, 'guards');

const toNumberOrNull = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
};

const normalizeState = (raw: unknown): FocusState => {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const duration = toNumberOrNull(value.durationMs);
  return {
    version: 1,
    active: value.active === true,
    startedAt: toNumberOrNull(value.startedAt),
    endsAt: toNumberOrNull(value.endsAt),
    endedAt: toNumberOrNull(value.endedAt),
    durationMs: duration && duration > 0 ? duration : DEFAULT_DURATION_MS,
    sessionId: typeof value.sessionId === 'string' && value.sessionId ? value.sessionId : null,
  };
};

const isActiveAt = (state: FocusState, now: number): boolean =>
  state.active && state.endsAt !== null && state.endsAt > now;

const readState = (): FocusState => {
  try {
    if (existsSync(STATE_FILE)) {
      return normalizeState(JSON.parse(readFileSync(STATE_FILE, 'utf8')));
    }
  } catch {
    // An unreadable state file means off; the helper writes atomically.
  }
  return normalizeState(null);
};

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const readInstalledSetup = (): InstalledSetup | null => {
  try {
    if (!existsSync(SETUP_FILE)) return null;
    const parsed = JSON.parse(readFileSync(SETUP_FILE, 'utf8')) as Partial<InstalledSetup>;
    if (typeof parsed.helperPath !== 'string' || !existsSync(parsed.helperPath)) return null;
    return {
      version: 1,
      installedAt: typeof parsed.installedAt === 'number' ? parsed.installedAt : 0,
      helperPath: parsed.helperPath,
      extensionId: typeof parsed.extensionId === 'string' ? parsed.extensionId : EXTENSION_ID,
    };
  } catch {
    return null;
  }
};

const runHelperAt = (helperPath: string, mode: 'start' | 'finalize' | 'register' | 'status'): Promise<HelperResult> =>
  new Promise((resolve, reject) => {
    execFile(
      helperPath,
      [mode],
      { timeout: 20000, windowsHide: true, maxBuffer: 1024 * 1024, env: process.env },
      (error, stdout, stderr) => {
        const text = String(stdout ?? '').trim();
        let parsed: HelperResult | null = null;
        if (text) {
          try {
            parsed = JSON.parse(text) as HelperResult;
          } catch {
            parsed = null;
          }
        }
        if (parsed && parsed.ok === false) {
          reject(new Error(parsed.error || 'The Focus Mode helper could not complete that.'));
          return;
        }
        if (error) {
          reject(new Error(parsed?.error || String(stderr ?? '').trim() || error.message));
          return;
        }
        if (!parsed) {
          reject(new Error('The Focus Mode helper returned no answer.'));
          return;
        }
        resolve(parsed);
      },
    );
  });

const runHelper = async (mode: 'start' | 'finalize' | 'status'): Promise<HelperResult> => {
  const setup = readInstalledSetup();
  if (!setup) throw new HttpError(409, 'Install the Focus Mode helper first.');
  return runHelperAt(setup.helperPath, mode);
};

const readGuard = (browser: 'chrome' | 'edge'): GuardInfo => {
  try {
    const file = path.join(GUARDS_DIR, `${browser}.json`);
    if (!existsSync(file)) return { installed: false, lastSeenAt: null };
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { lastSeenAt?: unknown };
    return { installed: true, lastSeenAt: toNumberOrNull(parsed.lastSeenAt) };
  } catch {
    return { installed: false, lastSeenAt: null };
  }
};

const getSetupInfo = (): SetupInfo => {
  const setup = readInstalledSetup();
  const manifestOk = existsSync(NATIVE_MANIFEST);
  const extensionOk = existsSync(path.join(EXTENSION_FOLDER, 'manifest.json'));
  return {
    platformSupported: process.platform === 'win32',
    helperInstalled: Boolean(setup && manifestOk && extensionOk),
    extensionFolder: EXTENSION_FOLDER,
    extensionFolderReady: extensionOk,
    guards: {
      chrome: readGuard('chrome'),
      edge: readGuard('edge'),
    },
  };
};

const installSetup = (): SetupInfo & { helperInstalled: boolean } => {
  if (process.platform !== 'win32') {
    throw new HttpError(400, 'Focus Mode supports Chrome and Edge on Windows only.');
  }
  if (!existsSync(HELPER_SOURCE)) {
    throw new HttpError(500, 'The Focus Mode package is missing its helper. Reinstall the extension.');
  }
  if (!existsSync(path.join(EXTENSION_SOURCE, 'manifest.json'))) {
    throw new HttpError(500, 'The Focus Mode package is missing its browser guard. Reinstall the extension.');
  }

  mkdirSync(DATA_DIR, { recursive: true });

  // A running native host locks its executable on Windows, so installs use a
  // source-addressed filename. Stable source keeps the same file; a changed
  // helper lands beside a still-running old one and old idle copies are swept.
  const sourceBytes = existsSync(HELPER_SOURCE_CODE) ? readFileSync(HELPER_SOURCE_CODE) : readFileSync(HELPER_SOURCE);
  const hash = createHash('sha256').update(sourceBytes).digest('hex').slice(0, 10);
  const installedHelper = path.join(DATA_DIR, `focus-guard-host-${hash}.exe`);
  if (!existsSync(installedHelper)) {
    cpSync(HELPER_SOURCE, installedHelper);
  }
  for (const entry of readdirSync(DATA_DIR)) {
    if (!/^focus-guard-host-[0-9a-f]{10}\.exe$/.test(entry)) continue;
    const candidate = path.join(DATA_DIR, entry);
    if (candidate === installedHelper) continue;
    try {
      unlinkSync(candidate);
    } catch {
      // Still running; it will be swept by a later install.
    }
  }

  rmSync(EXTENSION_FOLDER, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
  cpSync(EXTENSION_SOURCE, EXTENSION_FOLDER, { recursive: true, force: true });

  const registered = runHelperAtSync(installedHelper, 'register');
  writeFileSync(
    SETUP_FILE,
    `${JSON.stringify({
      version: 1,
      installedAt: Date.now(),
      helperPath: installedHelper,
      extensionId: registered.extensionId || EXTENSION_ID,
      manifestPath: registered.manifestPath || NATIVE_MANIFEST,
    }, null, 2)}\n`,
    'utf8',
  );
  return getSetupInfo();
};

const parseHelperOutput = (stdout: string): HelperResult => {
  let parsed: HelperResult | null = null;
  try {
    parsed = JSON.parse(stdout.trim()) as HelperResult;
  } catch {
    parsed = null;
  }
  if (!parsed) throw new HttpError(500, 'The Focus Mode helper returned no answer.');
  if (parsed.ok === false) throw new HttpError(500, parsed.error || 'The Focus Mode helper could not complete that.');
  return parsed;
};

const runHelperAtSync = (helperPath: string, mode: 'register'): HelperResult => {
  let stdout = '';
  try {
    stdout = execFileSync(helperPath, [mode], {
      timeout: 20000,
      windowsHide: true,
      encoding: 'utf8',
      env: process.env,
    });
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    let detail = '';
    try {
      const parsed = JSON.parse(String(err.stdout ?? '').trim()) as { error?: string };
      detail = parsed.error || '';
    } catch {
      detail = String(err.stderr ?? '').trim();
    }
    throw new HttpError(500, detail || err.message || 'Could not register the Focus Mode helper.');
  }
  return parseHelperOutput(stdout);
};

const getStatus = async (): Promise<{ state: FocusState; setup: SetupInfo; serverNow: number }> => {
  let state = readState();
  const now = Date.now();
  const setup = getSetupInfo();
  if (state.active && !isActiveAt(state, now) && setup.helperInstalled) {
    try {
      const finalized = await runHelper('finalize');
      state = normalizeState(finalized.state ?? readState());
    } catch {
      // The scheduled task or a browser guard can finish the same cleanup.
      state = readState();
    }
  }
  return { state, setup: getSetupInfo(), serverNow: Date.now() };
};

const startFocus = async (): Promise<{ state: FocusState; serverNow: number }> => {
  const now = Date.now();
  const current = readState();
  if (isActiveAt(current, now)) {
    // Already locked: return the running session untouched.
    return { state: current, serverNow: Date.now() };
  }

  if (process.platform !== 'win32') {
    throw new HttpError(400, 'Focus Mode supports Chrome and Edge on Windows only.');
  }
  const setup = getSetupInfo();
  if (!setup.helperInstalled) {
    throw new HttpError(409, 'Install the Focus Mode helper first.');
  }
  if (!setup.guards.chrome.installed || !setup.guards.edge.installed) {
    const missing: string[] = [];
    if (!setup.guards.chrome.installed) missing.push('Chrome');
    if (!setup.guards.edge.installed) missing.push('Edge');
    throw new HttpError(409, `Load the Focus Mode Guard in ${missing.join(' and ')} first.`);
  }

  const result = await runHelper('start');
  const state = normalizeState(result.state ?? readState());
  return { state, serverNow: Date.now() };
};

const readBody = (req: http.IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += String(chunk);
      if (body.length > 64 * 1024) {
        reject(new HttpError(413, 'Request body is too large.'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });

const sendJson = (res: http.ServerResponse, status: number, value: unknown): void => {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
};

const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';
const port = Number(process.env.OPENCHAMBER_SERVICE_PORT ?? 0);

const server = http.createServer((req, res) => {
  if (!token || req.headers.authorization !== `Bearer ${token}`) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }

  const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
  const method = req.method ?? 'GET';

  const handle = async (): Promise<void> => {
    await readBody(req).catch(() => undefined);
    if (method === 'GET' && pathname === '/health') {
      sendJson(res, 200, {});
      return;
    }
    if (method === 'GET' && pathname === '/status') {
      sendJson(res, 200, await getStatus());
      return;
    }
    if (method === 'POST' && pathname === '/start') {
      sendJson(res, 200, await startFocus());
      return;
    }
    if (method === 'POST' && pathname === '/setup/install') {
      const setup = installSetup();
      sendJson(res, 200, { setup, serverNow: Date.now() });
      return;
    }
    sendJson(res, 404, { error: 'Not found' });
  };

  void handle().catch((error: unknown) => {
    if (res.headersSent) return;
    if (error instanceof HttpError) {
      sendJson(res, error.status, { error: error.message });
      return;
    }
    const message = error instanceof Error ? error.message : 'Focus Mode could not complete that.';
    sendJson(res, 500, { error: message });
  });
});

if (!port) {
  console.error('OPENCHAMBER_SERVICE_PORT is required');
  process.exit(1);
}
server.listen(port, '127.0.0.1');
