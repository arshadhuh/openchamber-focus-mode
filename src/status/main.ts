// Focus Mode's Work Status section. It is the only place a lock can be started,
// and it never offers a stop, reset or pause while a lock is running.
import { connectHost } from '@openchamber/sdk';
import type { HostReadyContext } from '@openchamber/sdk';
import {
  applyHostReady,
  mountBadge,
  mountButton,
  mountProgress,
  type ButtonProps,
  type ProgressHandle,
  type Tone,
} from '@openchamber/sdk/ui';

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

type StatusResponse = { state: FocusState; setup: SetupInfo; serverNow: number };
type StartResponse = { state: FocusState; serverNow: number };

const SITE_NAMES = ['Instagram', 'YouTube', 'Reddit', 'LinkedIn'];
const POLL_ACTIVE_MS = 60_000;
const POLL_SETUP_MS = 3_500;

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('Missing #root');

const style = document.createElement('style');
style.textContent = `
  html, body { margin: 0; background: transparent; color: var(--oc-fg); font: 12px/1.45 var(--oc-font); }
  * { box-sizing: border-box; }
  #root { padding: 2px 0 4px; min-width: 0; }
  .num { font-variant-numeric: tabular-nums; }
  .muted { color: var(--oc-muted); }
  .small { font-size: 11.5px; }
  .tiny { font-size: 10.5px; line-height: 1.45; }
  .view { display: flex; flex-direction: column; min-width: 0; }
  .row { display: flex; align-items: flex-start; gap: 8px 10px; flex-wrap: wrap; }
  .grow { flex: 1 1 150px; min-width: 0; }
  .h { font-size: 13px; font-weight: 600; line-height: 1.3; }
  .sub { margin-top: 2px; color: var(--oc-muted); font-size: 11.5px; line-height: 1.45; }
  .actions { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; flex: none; }
  .btn-holder { display: inline-flex; }
  .divider { height: 1px; background: var(--oc-border); margin: 10px 0 8px; }
  .chips { display: flex; flex-wrap: wrap; gap: 5px; }
  .site { border: 1px solid var(--oc-border); border-radius: 999px; padding: 1px 8px; font-size: 10.5px; line-height: 1.6; color: var(--oc-fg); opacity: .9; white-space: nowrap; }
  .guards { display: inline-flex; flex-wrap: wrap; gap: 4px 12px; align-items: center; }
  .guard { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: var(--oc-muted); white-space: nowrap; }
  .dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
  .dot.ok { background: var(--oc-success); }
  .dot.wait { background: var(--oc-warning); }
  .lockline { display: flex; align-items: center; gap: 6px; color: var(--oc-info, var(--oc-primary)); font-weight: 600; font-size: 11.5px; margin-bottom: 2px; }
  .lockline svg { width: 13px; height: 13px; flex: none; }
  .countdown { font-size: 30px; font-weight: 650; letter-spacing: .015em; line-height: 1.15; }
  .remaining { font-size: 11.5px; color: var(--oc-muted); margin-top: 1px; }
  .progress-holder { margin: 10px 0 6px; }
  .progress-holder .oc-sdk-progress { gap: 0; }
  .progress-holder .oc-sdk-progress-label { display: none; }
  .between { display: flex; justify-content: space-between; align-items: center; gap: 4px 12px; flex-wrap: wrap; font-size: 11px; color: var(--oc-muted); }
  .lock-chips { margin-top: 9px; }
  .locknote { margin-top: 7px; font-size: 10.5px; color: var(--oc-muted); }
  .confirm-note { margin-top: 6px; font-size: 11px; color: var(--oc-warning-text, var(--oc-warning)); }
  .err { margin-top: 6px; font-size: 11px; color: var(--oc-error-text, var(--oc-error)); }
  .ready-foot { margin-top: 8px; font-size: 10.5px; color: var(--oc-muted); line-height: 1.45; }
  .steps { display: flex; flex-direction: column; gap: 7px; margin-top: 9px; }
  .step { display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border: 1px solid var(--oc-border); border-radius: max(6px, calc(var(--oc-radius) - 3px)); }
  .step.pending { border-color: color-mix(in srgb, var(--oc-warning) 40%, var(--oc-border)); }
  .mark { width: 18px; height: 18px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 10px; font-weight: 700; flex: none; margin-top: 1px; background: color-mix(in srgb, var(--oc-fg) 7%, transparent); color: var(--oc-muted); }
  .mark.ok { background: color-mix(in srgb, var(--oc-success) 16%, transparent); color: var(--oc-success-text, var(--oc-success)); }
  .mark.num { background: color-mix(in srgb, var(--oc-warning) 18%, transparent); color: var(--oc-warning-text, var(--oc-warning)); }
  .step-main { flex: 1; min-width: 0; }
  .step-title { font-weight: 600; font-size: 12px; line-height: 1.35; }
  .step-text { margin-top: 1px; font-size: 11px; line-height: 1.45; color: var(--oc-muted); }
  .step-actions { margin-top: 6px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .step-badge { flex: none; margin-top: 1px; }
  .setup-foot { margin-top: 8px; font-size: 10.5px; line-height: 1.45; color: var(--oc-muted); }
  code { font-family: var(--oc-mono); font-size: 10.5px; background: color-mix(in srgb, var(--oc-fg) 7%, transparent); padding: 0 4px; border-radius: 4px; }
  .note { padding: 3px 0; color: var(--oc-muted); font-size: 11.5px; }
  .note.error { color: var(--oc-error-text, var(--oc-error)); }
  .center { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
`;
document.head.append(style);

// ---------------------------------------------------------------------------
// Small DOM helpers. Controls come from the SDK kit so they follow every theme.

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const addButton = (parent: Element, props: ButtonProps): void => {
  const holder = el('div', 'btn-holder');
  parent.append(holder);
  mountButton(holder, props);
};

const addBadge = (parent: Element, label: string, tone: Tone = 'neutral'): void => {
  const holder = el('span', 'badge-holder');
  parent.append(holder);
  mountBadge(holder, { label, tone });
};

const addProgress = (parent: Element, value: number): ProgressHandle => {
  const holder = el('div', 'progress-holder');
  parent.append(holder);
  return mountProgress(holder, { value, tone: 'primary' });
};

const addChips = (parent: Element, className = 'chips'): void => {
  const chips = el('div', className);
  for (const name of SITE_NAMES) chips.append(el('span', 'site', name));
  parent.append(chips);
};

const addDot = (parent: Element, label: string, ok: boolean): void => {
  const item = el('span', 'guard');
  item.append(el('span', `dot ${ok ? 'ok' : 'wait'}`), document.createTextNode(label));
  parent.append(item);
};

// ---------------------------------------------------------------------------
// Formatting

const pad2 = (value: number): string => String(value).padStart(2, '0');

const formatRemaining = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
};

const formatShortRemaining = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 60000));
  if (total <= 0) return 'Finishing';
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return hours > 0 ? `${hours}h ${minutes}m left` : `${minutes}m left`;
};

const formatDurationHours = (durationMs: number): string => {
  const hours = durationMs / 3_600_000;
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(1);
};

const formatEndTime = (endsAt: number, locale: string | undefined): string => {
  const date = new Date(endsAt);
  try {
    return new Intl.DateTimeFormat(locale || undefined, { hour: 'numeric', minute: '2-digit' }).format(date);
  } catch {
    return date.toLocaleTimeString();
  }
};

const messageOf = (error: unknown): string => {
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return 'Focus Mode could not complete that.';
};

// ---------------------------------------------------------------------------
// State

let context: HostReadyContext | null = null;
let status: StatusResponse | null = null;
let view: 'loading' | 'error' | 'ready' | 'locked' | 'setup' = 'loading';
let loaded = false;
let started = false;
let errorText = '';
let loadError = '';
let confirming = false;
let busyAction: 'install' | 'start' | null = null;
let offsetMs = 0;
let lastFetchAt = 0;
let fetching = false;
let lastSummary = '';
let lastEndCheckAt = 0;
let tickTimer: number | null = null;
let pollTimer: number | null = null;

let lockedRefs: {
  countdown: HTMLElement;
  remaining: HTMLElement;
  progress: ProgressHandle;
  endTime: HTMLElement;
  finishNote: HTMLElement;
} | null = null;

const serverNow = (): number => Date.now() + offsetMs;

const remainingMs = (): number => {
  if (!status || status.state.endsAt === null) return 0;
  return Math.max(0, status.state.endsAt - serverNow());
};

const currentSetupDone = (setup: SetupInfo): boolean =>
  setup.helperInstalled && setup.guards.chrome.installed && setup.guards.edge.installed;

const currentView = (): typeof view => {
  if (!status) return loaded ? 'error' : 'loading';
  const state = status.state;
  const now = serverNow();
  if (state.active && (state.endsAt === null || state.endsAt > now)) return 'locked';
  // An expired active state is still "locked" for a moment while the helper finishes it.
  if (state.active) return 'locked';
  return currentSetupDone(status.setup) ? 'ready' : 'setup';
};

// ---------------------------------------------------------------------------
// API

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let response: { status: number; body: string };
  try {
    response = await host.serviceRequest({
      method,
      path,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    throw new Error(messageOf(error));
  }
  let parsed: unknown = null;
  try {
    parsed = response.body ? JSON.parse(response.body) : null;
  } catch {
    parsed = null;
  }
  if (response.status >= 200 && response.status < 300) {
    if (parsed === null) throw new Error('Focus Mode returned an unreadable answer.');
    return parsed as T;
  }
  const detail = parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
    ? (parsed as { error: string }).error
    : 'Focus Mode could not complete that.';
  throw new Error(detail);
}

const summarizeError = (error: unknown): string => {
  const message = messageOf(error);
  const code = error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : '';
  if (code === 'NO_SERVICE' || code === 'SERVICE_FAILED' || /NO_SERVICE|SERVICE_FAILED|service failed/i.test(message)) {
    return 'Focus Mode’s local service isn’t available. Approve it in Settings → Extensions, then try again.';
  }
  return message;
};

async function refreshStatus(): Promise<void> {
  if (fetching) return;
  fetching = true;
  try {
    const next = await request<StatusResponse>('GET', '/status');
    status = {
      state: next.state,
      setup: next.setup,
      serverNow: next.serverNow,
    };
    offsetMs = next.serverNow - Date.now();
    loaded = true;
    loadError = '';
    lastFetchAt = Date.now();
  } catch (error) {
    loaded = true;
    if (!status) {
      loadError = summarizeError(error);
    }
    // With a status already on screen, keep counting down locally and retry on the next tick.
  } finally {
    fetching = false;
    renderFromState();
  }
}

async function refreshIfStale(maxAgeMs = 4000): Promise<void> {
  if (fetching) return;
  if (Date.now() - lastFetchAt < maxAgeMs) return;
  await refreshStatus();
}

// ---------------------------------------------------------------------------
// Actions

async function startLock(): Promise<void> {
  if (busyAction) return;
  busyAction = 'start';
  errorText = '';
  renderFromState();
  try {
    const result = await request<StartResponse>('POST', '/start');
    if (status) {
      status = { state: result.state, setup: status.setup, serverNow: result.serverNow };
    }
    offsetMs = result.serverNow - Date.now();
    confirming = false;
    await refreshStatus();
  } catch (error) {
    errorText = summarizeError(error);
    void host.toast({ kind: 'error', message: errorText }).catch(() => undefined);
  } finally {
    busyAction = null;
    renderFromState();
  }
}

async function installHelper(): Promise<void> {
  if (busyAction) return;
  busyAction = 'install';
  errorText = '';
  renderFromState();
  try {
    await request<{ setup: SetupInfo; serverNow: number }>('POST', '/setup/install');
    if (status) status.setup = { ...status.setup };
    await refreshStatus();
  } catch (error) {
    errorText = summarizeError(error);
    void host.toast({ kind: 'error', message: errorText }).catch(() => undefined);
  } finally {
    busyAction = null;
    renderFromState();
  }
}

async function copyFolderPath(): Promise<void> {
  if (!status) return;
  try {
    await host.writeClipboard(status.setup.extensionFolder);
    await host.toast({ kind: 'success', message: 'Guard folder path copied' });
  } catch (error) {
    await host.toast({ kind: 'error', message: summarizeError(error) });
  }
}

// ---------------------------------------------------------------------------
// Rendering

function renderLoadingOrError(): void {
  root!.replaceChildren();
  lockedRefs = null;
  const note = el('div', `note${view === 'error' ? ' error' : ''}`);
  if (view === 'loading') {
    note.textContent = 'Reading Focus Mode…';
    root!.append(note);
    return;
  }
  note.textContent = loadError || 'Focus Mode is unavailable right now.';
  root!.append(note);
  const row = el('div', 'center');
  addButton(row, {
    label: 'Retry',
    variant: 'outline',
    size: 'xs',
    onClick: () => {
      loadError = '';
      view = 'loading';
      renderFromState();
      void refreshStatus();
    },
  });
  root!.append(row);
}

function renderReady(): void {
  if (!status) return;
  root!.replaceChildren();
  lockedRefs = null;

  const wrap = el('div', 'view');
  const row = el('div', 'row');
  const grow = el('div', 'grow');
  grow.append(
    el('div', 'h', 'Focus Mode is off'),
    el('div', 'sub', 'Start an 8-hour lock. Once it is on, there is no off switch.'),
  );

  const actions = el('div', 'actions');
  if (confirming) {
    addButton(actions, {
      label: 'Lock for 8 hours',
      variant: 'default',
      loading: busyAction === 'start',
      disabled: busyAction !== null,
      onClick: () => { void startLock(); },
    });
    addButton(actions, {
      label: 'Cancel',
      variant: 'ghost',
      size: 'sm',
      disabled: busyAction !== null,
      onClick: () => {
        confirming = false;
        errorText = '';
        renderFromState();
      },
    });
  } else {
    addButton(actions, {
      label: 'Start 8 hours',
      variant: 'default',
      onClick: () => {
        confirming = true;
        errorText = '';
        renderFromState();
      },
    });
  }
  row.append(grow, actions);
  wrap.append(row);

  if (confirming) {
    wrap.append(el('div', 'confirm-note', 'This starts the timer now. It cannot be paused, shortened, or turned off.'));
  }
  if (errorText) wrap.append(el('div', 'err', errorText));

  wrap.append(el('div', 'divider'));
  addChips(wrap);
  const guards = el('div', 'guards');
  guards.style.marginTop = '9px';
  addDot(guards, 'Chrome guard ready', status.setup.guards.chrome.installed);
  addDot(guards, 'Edge guard ready', status.setup.guards.edge.installed);
  wrap.append(guards);
  wrap.append(el('div', 'ready-foot', 'The browser guard blocks Instagram, YouTube, Reddit and LinkedIn only in Chrome and Edge.'));
  root!.append(wrap);
}

function renderLocked(): void {
  if (!status) return;
  const state = status.state;
  const duration = Math.max(1, state.durationMs);
  const remaining = remainingMs();
  const progressValue = Math.min(100, Math.max(0, ((duration - remaining) / duration) * 100));

  root!.replaceChildren();
  const wrap = el('div', 'view');

  const lockline = el('div', 'lockline');
  lockline.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg><span>Focus lock active</span>';
  wrap.append(lockline);

  const countdown = el('div', 'countdown num', remaining > 0 ? formatRemaining(remaining) : '00:00:00');
  countdown.setAttribute('aria-live', 'off');
  wrap.append(countdown);

  const remainingLabel = el('div', 'remaining', remaining > 0 ? `remaining of ${formatDurationHours(duration)} hours` : 'Finishing…');
  wrap.append(remainingLabel);

  const progress = addProgress(wrap, progressValue);

  const between = el('div', 'between');
  const endTime = el('span', '', state.endsAt !== null ? `Ends at ${formatEndTime(state.endsAt, context?.locale)}` : '');
  const guards = el('span', 'guards');
  addDot(guards, 'Chrome', status.setup.guards.chrome.installed);
  addDot(guards, 'Edge', status.setup.guards.edge.installed);
  between.append(endTime, guards);
  wrap.append(between);

  wrap.append(el('div', 'divider'));
  addChips(wrap, 'chips lock-chips');

  const finishNote = el('div', 'err');
  finishNote.hidden = true;
  wrap.append(finishNote);
  wrap.append(el('div', 'locknote', 'No off switch. It unlocks by itself when the timer reaches zero.'));

  root!.append(wrap);
  lockedRefs = { countdown, remaining: remainingLabel, progress, endTime, finishNote };
}

function addStepBadge(step: HTMLElement, label: string, tone: Tone): void {
  const holder = el('span', 'step-badge');
  step.append(holder);
  mountBadge(holder, { label, tone });
}

function addGuardStep(parent: Element, setup: SetupInfo, browser: 'chrome' | 'edge', stepNumber: number): void {
  const info = setup.guards[browser];
  const label = browser === 'chrome' ? 'Chrome' : 'Edge';
  const scheme = browser === 'chrome' ? 'chrome://extensions' : 'edge://extensions';
  const step = el('div', `step${info.installed ? '' : ' pending'}`);

  const mark = el('span', `mark ${info.installed ? 'ok' : 'num'}`, info.installed ? '✓' : String(stepNumber));
  step.append(mark);

  const main = el('div', 'step-main');
  main.append(el('div', 'step-title', label));
  if (info.installed) {
    main.append(el('div', 'step-text', 'Guard is loaded and checked in.'));
  } else {
    const text = el('div', 'step-text');
    text.append(
      document.createTextNode('Open '),
      el('code', '', scheme),
      document.createTextNode(', turn on Developer mode, click Load unpacked, and pick the guard folder.'),
    );
    main.append(text);
    const actions = el('div', 'step-actions');
    addButton(actions, {
      label: 'Copy guard folder path',
      variant: 'outline',
      size: 'xs',
      onClick: () => { void copyFolderPath(); },
    });
    main.append(actions);
  }
  step.append(main);
  addStepBadge(step, info.installed ? 'Ready' : 'Waiting', info.installed ? 'success' : 'warning');
  parent.append(step);
}

function renderSetup(): void {
  if (!status) return;
  const setup = status.setup;
  root!.replaceChildren();
  lockedRefs = null;

  const wrap = el('div', 'view');
  if (!setup.platformSupported) {
    wrap.append(
      el('div', 'h', 'Focus Mode needs Windows'),
      el('div', 'sub', 'Blocking Chrome and Edge for Focus Mode is supported on Windows only.'),
    );
    root!.append(wrap);
    return;
  }

  wrap.append(
    el('div', 'h', setup.helperInstalled ? 'Finish browser guard setup' : 'Set up Focus Mode'),
    el(
      'div',
      'sub',
      setup.helperInstalled
        ? 'The guard does the blocking inside Chrome and Edge. Focus Mode stays off until both browsers check in.'
        : 'Install the local helper once, then load the guard in Chrome and Edge. Neither browser is touched until you start a lock.',
    ),
  );

  if (errorText) wrap.append(el('div', 'err', errorText));

  const steps = el('div', 'steps');
  if (!setup.helperInstalled) {
    const step = el('div', 'step pending');
    step.append(el('span', 'mark num', '1'));
    const main = el('div', 'step-main');
    main.append(
      el('div', 'step-title', 'Install the helper'),
      el('div', 'step-text', 'Copies the guard folder and registers the helper for Chrome and Edge. No administrator rights needed.'),
    );
    const actions = el('div', 'step-actions');
    addButton(actions, {
      label: 'Install helper',
      variant: 'default',
      size: 'xs',
      loading: busyAction === 'install',
      disabled: busyAction !== null,
      onClick: () => { void installHelper(); },
    });
    main.append(actions);
    step.append(main);
    addStepBadge(step, 'Step 1', 'warning');
    steps.append(step);
  } else {
    const helperStep = el('div', 'step');
    helperStep.append(el('span', 'mark ok', '✓'));
    const helperMain = el('div', 'step-main');
    helperMain.append(
      el('div', 'step-title', 'Helper installed'),
      el('div', 'step-text', 'Helper and browser registration are in place.'),
    );
    helperStep.append(helperMain);
    addStepBadge(helperStep, 'Ready', 'success');
    steps.append(helperStep);

    addGuardStep(steps, setup, 'chrome', 2);
    addGuardStep(steps, setup, 'edge', 3);
  }
  wrap.append(steps);

  if (setup.helperInstalled) {
    wrap.append(el(
      'div',
      'setup-foot',
      'Repeat in every Chrome and Edge profile you use. To cover private windows, allow Focus Mode Guard in Incognito or InPrivate. This strip updates by itself when a guard checks in.',
    ));
  }
  root!.append(wrap);
}

function renderFromState(): void {
  view = currentView();
  if (view === 'loading' || view === 'error') renderLoadingOrError();
  else if (view === 'locked') renderLocked();
  else if (view === 'ready') renderReady();
  else renderSetup();
  configureTimers();
  updateSummary();
  reportHeight();
}

function tick(): void {
  if (view !== 'locked' || !status || !lockedRefs) return;
  const now = serverNow();
  const remaining = Math.max(0, (status.state.endsAt ?? 0) - now);
  const duration = Math.max(1, status.state.durationMs);
  const progress = Math.min(100, Math.max(0, ((duration - remaining) / duration) * 100));

  lockedRefs.countdown.textContent = formatRemaining(remaining);
  lockedRefs.progress.update({ value: progress });
  if (remaining <= 0) {
    lockedRefs.remaining.textContent = 'Finishing…';
    if (now - lastEndCheckAt > 2000) {
      lastEndCheckAt = now;
      void refreshStatus();
    }
  }
  updateSummary();
  if (status.state.endsAt !== null) {
    lockedRefs.endTime.textContent = `Ends at ${formatEndTime(status.state.endsAt, context?.locale)}`;
  }
}

function clearTimer(handle: number | null): null {
  if (handle !== null) window.clearInterval(handle);
  return null;
}

function configureTimers(): void {
  if (view !== 'locked') {
    tickTimer = clearTimer(tickTimer);
  } else if (tickTimer === null) {
    tickTimer = window.setInterval(tick, 1000);
  }

  const nextPoll = view === 'locked' ? POLL_ACTIVE_MS : view === 'setup' ? POLL_SETUP_MS : null;
  if (nextPoll === null) {
    pollTimer = clearTimer(pollTimer);
  } else if (pollTimer === null) {
    pollTimer = window.setInterval(() => {
      if (fetching) return;
      if (view === 'setup' || view === 'locked') void refreshStatus();
    }, nextPoll);
  }
}

// OpenChamber 2.11 has no collapsed-section summary yet; use it when the host
// supports it, and quietly do nothing on hosts that don't.
type SummaryHost = { setStatusSummary?: (text: string | null) => Promise<void> };
const summaryHost = host as unknown as SummaryHost;

function summarySupported(): boolean {
  const features = context?.features as Record<string, unknown> | undefined;
  return Boolean(features?.statusSummary && typeof summaryHost.setStatusSummary === 'function');
}

function updateSummary(): void {
  if (!summarySupported()) return;
  let text = '';
  if (view === 'locked' && status) {
    const remaining = remainingMs();
    text = remaining > 0 ? `On · ${formatShortRemaining(remaining)}` : 'On · finishing';
  } else if (view === 'ready') {
    text = 'Off · ready';
  } else if (view === 'setup') {
    text = 'Setup needed';
  } else if (view === 'error') {
    text = 'Unavailable';
  }
  if (text === lastSummary) return;
  lastSummary = text;
  void summaryHost.setStatusSummary?.(text || null).catch(() => {
    lastSummary = '';
  });
}

let reportedHeight = -1;
function reportHeight(): void {
  const height = Math.ceil(root!.getBoundingClientRect().height);
  if (height <= 0 || height === reportedHeight) return;
  reportedHeight = height;
  void host.setHeight(height).catch(() => undefined);
}

new ResizeObserver(() => reportHeight()).observe(root);

// ---------------------------------------------------------------------------

window.addEventListener('focus', () => { void refreshIfStale(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refreshIfStale();
});

host.onReady((readyContext) => {
  context = readyContext;
  applyHostReady(readyContext, document.documentElement);
  if (started) {
    // A new statusScope clears the collapsed summary; publish it again.
    lastSummary = '';
    updateSummary();
    return;
  }
  started = true;
  renderLoadingOrError();
  void refreshStatus();
});
