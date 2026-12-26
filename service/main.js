// src/service/main.ts
import http from "node:http";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
var SERVICE_DIR = path.dirname(fileURLToPath(import.meta.url));
var PACKAGE_DIR = path.resolve(SERVICE_DIR, "..");
var DEFAULT_DURATION_MS = 4 * 60 * 60 * 1000;
var EXTENSION_ID = "nmohacpfhmojiodgiaefnhcmpipljgim";
var NATIVE_HOST_NAME = "com.openchamber.focus_mode";
var DATA_DIR = process.env.FOCUS_MODE_DATA_DIR?.trim() ? path.resolve(process.env.FOCUS_MODE_DATA_DIR.trim()) : path.join(process.env.LOCALAPPDATA || path.join(homedir(), "AppData", "Local"), "FocusMode");
var HELPER_SOURCE = path.join(PACKAGE_DIR, "helper", "focus-guard-host.exe");
var HELPER_SOURCE_CODE = path.join(PACKAGE_DIR, "helper", "FocusGuardHost.cs");
var EXTENSION_SOURCE = path.join(PACKAGE_DIR, "browser-extension");
var EXTENSION_FOLDER = path.join(DATA_DIR, "browser-extension");
var SETUP_FILE = path.join(DATA_DIR, "setup.json");
var STATE_FILE = path.join(DATA_DIR, "state.json");
var NATIVE_MANIFEST = path.join(DATA_DIR, `${NATIVE_HOST_NAME}.json`);
var GUARDS_DIR = path.join(DATA_DIR, "guards");
var toNumberOrNull = (value) => {
  if (typeof value === "number" && Number.isFinite(value))
    return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed))
      return parsed;
  }
  return null;
};
var normalizeState = (raw) => {
  const value = raw && typeof raw === "object" ? raw : {};
  const duration = toNumberOrNull(value.durationMs);
  return {
    version: 1,
    active: value.active === true,
    startedAt: toNumberOrNull(value.startedAt),
    endsAt: toNumberOrNull(value.endsAt),
    endedAt: toNumberOrNull(value.endedAt),
    durationMs: duration && duration > 0 ? duration : DEFAULT_DURATION_MS,
    sessionId: typeof value.sessionId === "string" && value.sessionId ? value.sessionId : null
  };
};
var isActiveAt = (state, now) => state.active && state.endsAt !== null && state.endsAt > now;
var readState = () => {
  try {
    if (existsSync(STATE_FILE)) {
      return normalizeState(JSON.parse(readFileSync(STATE_FILE, "utf8")));
    }
  } catch {}
  return normalizeState(null);
};

class HttpError extends Error {
  status;
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
var readInstalledSetup = () => {
  try {
    if (!existsSync(SETUP_FILE))
      return null;
    const parsed = JSON.parse(readFileSync(SETUP_FILE, "utf8"));
    if (typeof parsed.helperPath !== "string" || !existsSync(parsed.helperPath))
      return null;
    return {
      version: 1,
      installedAt: typeof parsed.installedAt === "number" ? parsed.installedAt : 0,
      helperPath: parsed.helperPath,
      extensionId: typeof parsed.extensionId === "string" ? parsed.extensionId : EXTENSION_ID
    };
  } catch {
    return null;
  }
};
var runHelperAt = (helperPath, mode) => new Promise((resolve, reject) => {
  execFile(helperPath, [mode], { timeout: 20000, windowsHide: true, maxBuffer: 1024 * 1024, env: process.env }, (error, stdout, stderr) => {
    const text = String(stdout ?? "").trim();
    let parsed = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (parsed && parsed.ok === false) {
      reject(new Error(parsed.error || "The Focus Mode helper could not complete that."));
      return;
    }
    if (error) {
      reject(new Error(parsed?.error || String(stderr ?? "").trim() || error.message));
      return;
    }
    if (!parsed) {
      reject(new Error("The Focus Mode helper returned no answer."));
      return;
    }
    resolve(parsed);
  });
});
var runHelper = async (mode) => {
  const setup = readInstalledSetup();
  if (!setup)
    throw new HttpError(409, "Install the Focus Mode helper first.");
  return runHelperAt(setup.helperPath, mode);
};
var readGuard = (browser) => {
  try {
    const file = path.join(GUARDS_DIR, `${browser}.json`);
    if (!existsSync(file))
      return { installed: false, lastSeenAt: null };
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return { installed: true, lastSeenAt: toNumberOrNull(parsed.lastSeenAt) };
  } catch {
    return { installed: false, lastSeenAt: null };
  }
};
var getSetupInfo = () => {
  const setup = readInstalledSetup();
  const manifestOk = existsSync(NATIVE_MANIFEST);
  const extensionOk = existsSync(path.join(EXTENSION_FOLDER, "manifest.json"));
  return {
    platformSupported: process.platform === "win32",
    helperInstalled: Boolean(setup && manifestOk && extensionOk),
    extensionFolder: EXTENSION_FOLDER,
    extensionFolderReady: extensionOk,
    guards: {
      chrome: readGuard("chrome"),
      edge: readGuard("edge")
    }
  };
};
var installSetup = () => {
  if (process.platform !== "win32") {
    throw new HttpError(400, "Focus Mode supports Chrome and Edge on Windows only.");
  }
  if (!existsSync(HELPER_SOURCE)) {
    throw new HttpError(500, "The Focus Mode package is missing its helper. Reinstall the extension.");
  }
  if (!existsSync(path.join(EXTENSION_SOURCE, "manifest.json"))) {
    throw new HttpError(500, "The Focus Mode package is missing its browser guard. Reinstall the extension.");
  }
  mkdirSync(DATA_DIR, { recursive: true });
  const sourceBytes = existsSync(HELPER_SOURCE_CODE) ? readFileSync(HELPER_SOURCE_CODE) : readFileSync(HELPER_SOURCE);
  const hash = createHash("sha256").update(sourceBytes).digest("hex").slice(0, 10);
  const installedHelper = path.join(DATA_DIR, `focus-guard-host-${hash}.exe`);
  if (!existsSync(installedHelper)) {
    cpSync(HELPER_SOURCE, installedHelper);
  }
  for (const entry of readdirSync(DATA_DIR)) {
    if (!/^focus-guard-host-[0-9a-f]{10}\.exe$/.test(entry))
      continue;
    const candidate = path.join(DATA_DIR, entry);
    if (candidate === installedHelper)
      continue;
    try {
      unlinkSync(candidate);
    } catch {}
  }
  rmSync(EXTENSION_FOLDER, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
  cpSync(EXTENSION_SOURCE, EXTENSION_FOLDER, { recursive: true, force: true });
  const registered = runHelperAtSync(installedHelper, "register");
  writeFileSync(SETUP_FILE, `${JSON.stringify({
    version: 1,
    installedAt: Date.now(),
    helperPath: installedHelper,
    extensionId: registered.extensionId || EXTENSION_ID,
    manifestPath: registered.manifestPath || NATIVE_MANIFEST
  }, null, 2)}
`, "utf8");
  return getSetupInfo();
};
var parseHelperOutput = (stdout) => {
  let parsed = null;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    parsed = null;
  }
  if (!parsed)
    throw new HttpError(500, "The Focus Mode helper returned no answer.");
  if (parsed.ok === false)
    throw new HttpError(500, parsed.error || "The Focus Mode helper could not complete that.");
  return parsed;
};
var runHelperAtSync = (helperPath, mode) => {
  let stdout = "";
  try {
    stdout = execFileSync(helperPath, [mode], {
      timeout: 20000,
      windowsHide: true,
      encoding: "utf8",
      env: process.env
    });
  } catch (error) {
    const err = error;
    let detail = "";
    try {
      const parsed = JSON.parse(String(err.stdout ?? "").trim());
      detail = parsed.error || "";
    } catch {
      detail = String(err.stderr ?? "").trim();
    }
    throw new HttpError(500, detail || err.message || "Could not register the Focus Mode helper.");
  }
  return parseHelperOutput(stdout);
};
var getStatus = async () => {
  let state = readState();
  const now = Date.now();
  const setup = getSetupInfo();
  if (state.active && !isActiveAt(state, now) && setup.helperInstalled) {
    try {
      const finalized = await runHelper("finalize");
      state = normalizeState(finalized.state ?? readState());
    } catch {
      state = readState();
    }
  }
  return { state, setup: getSetupInfo(), serverNow: Date.now() };
};
var startFocus = async () => {
  const now = Date.now();
  const current = readState();
  if (isActiveAt(current, now)) {
    return { state: current, serverNow: Date.now() };
  }
  if (process.platform !== "win32") {
    throw new HttpError(400, "Focus Mode supports Chrome and Edge on Windows only.");
  }
  const setup = getSetupInfo();
  if (!setup.helperInstalled) {
    throw new HttpError(409, "Install the Focus Mode helper first.");
  }
  if (!setup.guards.chrome.installed || !setup.guards.edge.installed) {
    const missing = [];
    if (!setup.guards.chrome.installed)
      missing.push("Chrome");
    if (!setup.guards.edge.installed)
      missing.push("Edge");
    throw new HttpError(409, `Load the Focus Mode Guard in ${missing.join(" and ")} first.`);
  }
  const result = await runHelper("start");
  const state = normalizeState(result.state ?? readState());
  return { state, serverNow: Date.now() };
};
var readBody = (req) => new Promise((resolve, reject) => {
  let body = "";
  req.on("data", (chunk) => {
    body += String(chunk);
    if (body.length > 64 * 1024) {
      reject(new HttpError(413, "Request body is too large."));
      req.destroy();
    }
  });
  req.on("end", () => resolve(body));
  req.on("error", reject);
});
var sendJson = (res, status, value) => {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  });
  res.end(body);
};
var token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
var port = Number(process.env.OPENCHAMBER_SERVICE_PORT ?? 0);
var server = http.createServer((req, res) => {
  if (!token || req.headers.authorization !== `Bearer ${token}`) {
    sendJson(res, 401, { error: "unauthorized" });
    return;
  }
  const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  const method = req.method ?? "GET";
  const handle = async () => {
    await readBody(req).catch(() => {
      return;
    });
    if (method === "GET" && pathname === "/health") {
      sendJson(res, 200, {});
      return;
    }
    if (method === "GET" && pathname === "/status") {
      sendJson(res, 200, await getStatus());
      return;
    }
    if (method === "POST" && pathname === "/start") {
      sendJson(res, 200, await startFocus());
      return;
    }
    if (method === "POST" && pathname === "/setup/install") {
      const setup = installSetup();
      sendJson(res, 200, { setup, serverNow: Date.now() });
      return;
    }
    sendJson(res, 404, { error: "Not found" });
  };
  handle().catch((error) => {
    if (res.headersSent)
      return;
    if (error instanceof HttpError) {
      sendJson(res, error.status, { error: error.message });
      return;
    }
    const message = error instanceof Error ? error.message : "Focus Mode could not complete that.";
    sendJson(res, 500, { error: message });
  });
});
if (!port) {
  console.error("OPENCHAMBER_SERVICE_PORT is required");
  process.exit(1);
}
server.listen(port, "127.0.0.1");
