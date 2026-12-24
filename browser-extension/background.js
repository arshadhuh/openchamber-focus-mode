/* Focus Mode Guard service worker.
 * Blocking is done by two declarativeNetRequest rules, not by intercepting
 * traffic in JavaScript. A persistent native-messaging port to the tiny local
 * helper pushes lock start/end instantly; while connected there is no polling
 * and no timer work in the extension. The helper process sleeps on events. */
importScripts('shared.js');

const NATIVE_HOST = 'com.openchamber.focus_mode';
const FOCUS_KEY = 'focusState';
const RULE_IDS = [1, 2];
const NON_MAIN_TYPES = [
  'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket',
  'webtransport', 'webbundle', 'other',
];
const TAB_PATTERNS = FM_BLOCKED_DOMAINS.flatMap((domain) => [`*://*.${domain}/*`]);

let port = null;
let connecting = false;
let applyChain = Promise.resolve();
let endRequested = false;

function detectBrowser() {
  return /Edg\//.test(navigator.userAgent) ? 'edge' : 'chrome';
}

function desiredRules() {
  return [
    {
      id: 1,
      priority: 2,
      action: { type: 'redirect', redirect: { extensionPath: '/blocked.html' } },
      condition: { requestDomains: FM_BLOCKED_DOMAINS, resourceTypes: ['main_frame'] },
    },
    {
      id: 2,
      priority: 1,
      action: { type: 'block' },
      condition: { requestDomains: FM_BLOCKED_DOMAINS, resourceTypes: NON_MAIN_TYPES },
    },
  ];
}

async function syncRules(active) {
  try {
    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    const removeRuleIds = existing.map((rule) => rule.id);
    const addRules = active ? desiredRules() : [];
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
  } catch (error) {
    console.error('Focus Mode Guard: could not update blocking rules', error);
  }
}

async function enforceOpenTabs() {
  const blockedUrl = chrome.runtime.getURL('blocked.html');
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: TAB_PATTERNS });
  } catch (error) {
    console.warn('Focus Mode Guard: could not inspect open tabs', error);
    return;
  }
  for (const tab of tabs) {
    if (typeof tab.id !== 'number' || !tab.url || tab.url.startsWith(blockedUrl)) continue;
    try {
      await chrome.tabs.update(tab.id, { url: blockedUrl });
    } catch {
      // The tab may have closed while we were looping.
    }
  }
}

async function updateBadge(active) {
  try {
    await chrome.action.setBadgeBackgroundColor({ color: '#c2410c' });
    await chrome.action.setBadgeText({ text: active ? 'ON' : '' });
    await chrome.action.setTitle({ title: active ? 'Focus Mode Guard — locked' : 'Focus Mode Guard' });
  } catch {
    // Badge is cosmetic.
  }
}

function sessionKey(state) {
  if (state.sessionId) return state.sessionId;
  return `${state.startedAt ?? 0}-${state.endsAt ?? 0}`;
}

async function applyHostStateInner(raw) {
  const now = Date.now();
  const state = fmNormalizeState(raw);
  if (state.active && (state.endsAt === null || state.endsAt <= now)) {
    state.active = false;
    state.endedAt = state.endedAt ?? state.endsAt ?? now;
  }
  const active = fmIsActive(state, now);
  const previous = await chrome.storage.local.get([FOCUS_KEY, 'enforcedSessionId']);
  const previousSession = typeof previous.enforcedSessionId === 'string' ? previous.enforcedSessionId : null;

  await chrome.storage.local.set({
    [FOCUS_KEY]: state,
    guardConnected: true,
    lastSyncAt: now,
    guardBrowser: detectBrowser(),
  });

  await syncRules(active);

  if (active && state.endsAt !== null) {
    const key = sessionKey(state);
    if (previousSession !== key) {
      await enforceOpenTabs();
      await chrome.storage.local.set({ enforcedSessionId: key });
    }
    try {
      chrome.alarms.create('focus-end', { when: Math.max(now + 500, state.endsAt + 300) });
    } catch (error) {
      console.warn('Focus Mode Guard: could not schedule the end check', error);
    }
  } else {
    try {
      chrome.alarms.clear('focus-end');
    } catch {
      // Ignore.
    }
    await chrome.storage.local.remove('enforcedSessionId');
  }
  await updateBadge(active);
}

function queueApply(raw) {
  applyChain = applyChain
    .then(() => applyHostStateInner(raw))
    .catch((error) => console.error('Focus Mode Guard: could not apply state', error));
  return applyChain;
}

async function expireLocallyIfDue() {
  const stored = await chrome.storage.local.get(FOCUS_KEY);
  const state = fmNormalizeState(stored[FOCUS_KEY]);
  if (!state.active) return;
  if (state.endsAt !== null && Date.now() < state.endsAt) return;
  const next = {
    ...state,
    active: false,
    endedAt: state.endedAt ?? state.endsAt ?? Date.now(),
  };
  await chrome.storage.local.set({ [FOCUS_KEY]: next, lastSyncAt: Date.now() });
  await syncRules(false);
  try {
    await chrome.alarms.clear('focus-end');
  } catch {
    // Ignore.
  }
  await chrome.storage.local.remove('enforcedSessionId');
  await updateBadge(false);
}

function sendSync() {
  if (!port) return;
  try {
    port.postMessage({ type: 'sync' });
  } catch {
    // onDisconnect will reconnect.
  }
}

async function finishAtEnd() {
  await expireLocallyIfDue().catch(() => undefined);
  sendSync();
}

function localExpiryCopy(raw) {
  const state = fmNormalizeState(raw);
  if (state.active && (state.endsAt === null || state.endsAt <= Date.now())) {
    return {
      ...state,
      active: false,
      endedAt: state.endedAt ?? state.endsAt ?? Date.now(),
    };
  }
  return state;
}

async function resumeAfterWake() {
  const stored = await chrome.storage.local.get([FOCUS_KEY, 'enforcedSessionId']);
  if (!stored[FOCUS_KEY]) {
    // Never seen the helper yet. Keep the browser clean, then let the connection fill state in.
    await syncRules(false);
    await updateBadge(false);
    return;
  }
  const state = localExpiryCopy(stored[FOCUS_KEY]);
  if (state.active && state.endsAt !== null) {
    await chrome.storage.local.set({ [FOCUS_KEY]: state, lastSyncAt: Date.now() });
    await syncRules(true);
    await updateBadge(true);
    const key = sessionKey(state);
    try {
      chrome.alarms.create('focus-end', { when: Math.max(Date.now() + 500, state.endsAt + 300) });
    } catch {
      // Ignore.
    }
    if (stored.enforcedSessionId !== key) {
      await enforceOpenTabs();
      await chrome.storage.local.set({ enforcedSessionId: key });
    }
  } else {
    await chrome.storage.local.set({ [FOCUS_KEY]: state, lastSyncAt: Date.now() });
    await syncRules(false);
    try {
      await chrome.alarms.clear('focus-end');
    } catch {
      // Ignore.
    }
    await chrome.storage.local.remove('enforcedSessionId');
    await updateBadge(false);
  }
}

function scheduleReconnect() {
  try {
    chrome.alarms.create('reconnect', { delayInMinutes: 0.5 });
  } catch {
    try {
      chrome.alarms.create('reconnect', { delayInMinutes: 1 });
    } catch {
      // Ignore.
    }
  }
}

function markDisconnected() {
  void chrome.storage.local.set({ guardConnected: false }).catch(() => undefined);
}

function ensureConnection() {
  if (port || connecting) return;
  connecting = true;
  let nextPort = null;
  try {
    nextPort = chrome.runtime.connectNative(NATIVE_HOST);
    port = nextPort;
    nextPort.onMessage.addListener((message) => {
      if (!message || message.type !== 'state') return;
      try {
        chrome.alarms.clear('reconnect');
      } catch {
        // Ignore.
      }
      void queueApply(message.state);
    });
    nextPort.onDisconnect.addListener(() => {
      // Reading lastError suppresses the unchecked-error warning in the worker console.
      void chrome.runtime.lastError;
      if (port === nextPort) port = null;
      connecting = false;
      markDisconnected();
      scheduleReconnect();
    });
    nextPort.postMessage({
      type: 'hello',
      browser: detectBrowser(),
      extVersion: chrome.runtime.getManifest().version,
    });
    connecting = false;
  } catch {
    if (port === nextPort) port = null;
    connecting = false;
    markDisconnected();
    scheduleReconnect();
  }
}

function kick() {
  void resumeAfterWake().catch((error) => console.error('Focus Mode Guard: resume failed', error));
  ensureConnection();
}

chrome.runtime.onInstalled.addListener(kick);
chrome.runtime.onStartup.addListener(kick);

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'focus-end') {
    void finishAtEnd();
  } else if (alarm.name === 'reconnect') {
    ensureConnection();
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const type = message && message.type;
  if (type === 'wake') {
    ensureConnection();
    sendSync();
    sendResponse({ ok: true });
    return false;
  }
  if (type === 'endIfDue') {
    if (!endRequested) {
      endRequested = true;
      void finishAtEnd().finally(() => {
        endRequested = false;
      });
    }
    sendResponse({ ok: true });
    return false;
  }
  if (type === 'getSnapshot') {
    chrome.storage.local
      .get([FOCUS_KEY, 'guardConnected', 'guardBrowser', 'lastSyncAt'])
      .then((data) => sendResponse({ ok: true, ...data }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  return false;
});

kick();
