/* Shared constants and tiny formatters for the Focus Mode Guard extension. */
const FM_BLOCKED_SITES = [
  { name: 'Instagram', domains: ['instagram.com', 'instagr.am'] },
  { name: 'YouTube', domains: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'] },
  { name: 'Reddit', domains: ['reddit.com', 'redd.it'] },
  { name: 'LinkedIn', domains: ['linkedin.com', 'lnkd.in'] },
];
const FM_BLOCKED_DOMAINS = FM_BLOCKED_SITES.flatMap((site) => site.domains);
const FM_DURATION_MS = 4 * 60 * 60 * 1000;

function fmNormalizeState(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const toNumber = (input) => (typeof input === 'number' && Number.isFinite(input) ? input : null);
  const duration = toNumber(value.durationMs);
  return {
    version: 1,
    active: value.active === true,
    startedAt: toNumber(value.startedAt),
    endsAt: toNumber(value.endsAt),
    endedAt: toNumber(value.endedAt),
    durationMs: duration && duration > 0 ? duration : FM_DURATION_MS,
    sessionId: typeof value.sessionId === 'string' && value.sessionId ? value.sessionId : null,
  };
}

function fmIsActive(state, now) {
  return Boolean(state && state.active && state.endsAt !== null && state.endsAt > now);
}

function fmFormatRemaining(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

function fmFormatEndTime(endsAt, locale) {
  try {
    return new Intl.DateTimeFormat(locale || undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(endsAt));
  } catch {
    return new Date(endsAt).toLocaleTimeString();
  }
}
