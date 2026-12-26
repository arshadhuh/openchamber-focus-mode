import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dir, '..');
const EXT = path.join(ROOT, 'browser-extension');
const manifest = JSON.parse(readFileSync(path.join(EXT, 'manifest.json'), 'utf8')) as {
  key: string;
  permissions: string[];
  host_permissions: string[];
  background: { service_worker: string };
  action: { default_popup: string; default_icon: Record<string, string> };
  icons: Record<string, string>;
  web_accessible_resources: Array<{ resources: string[]; matches: string[] }>;
};
const helperSource = readFileSync(path.join(ROOT, 'helper', 'FocusGuardHost.cs'), 'utf8');

function contextFromShared() {
  const sandbox: Record<string, any> = {};
  vm.createContext(sandbox);
  const code = `${readFileSync(path.join(EXT, 'shared.js'), 'utf8')}
    globalThis.__shared = { FM_BLOCKED_SITES, FM_BLOCKED_DOMAINS, FM_DURATION_MS, fmNormalizeState, fmIsActive, fmFormatRemaining, fmFormatEndTime };`;
  vm.runInContext(code, sandbox);
  return sandbox.__shared as Record<string, any>;
}

describe('Focus Mode Guard extension package', () => {
  test('has one fixed extension ID shared by the manifest, helper and service', () => {
    const der = Buffer.from(manifest.key, 'base64');
    const hex = createHash('sha256').update(der).digest('hex').slice(0, 32);
    const id = [...hex].map((char) => String.fromCharCode(97 + parseInt(char, 16))).join('');
    expect(id).toBe('nmohacpfhmojiodgiaefnhcmpipljgim');
    expect(helperSource).toContain(`ExtensionId = "${id}"`);
    const service = readFileSync(path.join(ROOT, 'src', 'service', 'main.ts'), 'utf8');
    expect(service).toContain(`EXTENSION_ID = '${id}'`);
  });

  test('declares only the permissions it needs', () => {
    expect(manifest.permissions.sort()).toEqual(['alarms', 'declarativeNetRequest', 'nativeMessaging', 'storage']);
    expect(manifest.permissions).not.toContain('tabs');
    expect(manifest.permissions).not.toContain('<all_urls>');
  });

  test('covers every blocked domain with host permissions', () => {
    const shared = contextFromShared();
    const domains: string[] = shared.FM_BLOCKED_DOMAINS;
    expect(domains).toEqual([
      'instagram.com', 'instagr.am',
      'youtube.com', 'youtu.be', 'youtube-nocookie.com',
      'reddit.com', 'redd.it',
      'linkedin.com', 'lnkd.in',
    ]);
    for (const domain of domains) {
      expect(manifest.host_permissions).toContain(`*://*.${domain}/*`);
    }
  });

  test('ships every referenced file and valid scripts', () => {
    const files = [
      manifest.background.service_worker,
      manifest.action.default_popup,
      ...Object.values(manifest.action.default_icon),
      ...Object.values(manifest.icons),
      ...manifest.web_accessible_resources.flatMap((entry) => entry.resources),
      'popup.js', 'popup.css', 'blocked.js', 'blocked.css', 'shared.js',
    ];
    for (const file of files) {
      expect(existsSync(path.join(EXT, file))).toBe(true);
    }
    for (const file of ['background.js', 'popup.js', 'blocked.js', 'shared.js']) {
      const code = readFileSync(path.join(EXT, file), 'utf8');
      expect(() => new Function(code)).not.toThrow();
    }
    expect(manifest.web_accessible_resources[0]!.resources).toContain('blocked.html');
  });

  test('formats remaining time and guards against invalid state', () => {
    const shared = contextFromShared();
    expect(shared.FM_DURATION_MS).toBe(4 * 60 * 60 * 1000);
    expect(shared.fmFormatRemaining(8 * 3600 * 1000)).toBe('08:00:00');
    expect(shared.fmFormatRemaining(7 * 3600 * 1000 + 42 * 60 * 1000 + 18 * 1000)).toBe('07:42:18');
    expect(shared.fmFormatRemaining(1)).toBe('00:00:01');
    expect(shared.fmFormatRemaining(-50)).toBe('00:00:00');
    const normalized = shared.fmNormalizeState({ active: true, endsAt: 123, durationMs: 1000 });
    expect(normalized).toEqual({
      version: 1,
      active: true,
      startedAt: null,
      endsAt: 123,
      endedAt: null,
      durationMs: 1000,
      sessionId: null,
    });
    expect(shared.fmIsActive(normalized, 122)).toBe(true);
    expect(shared.fmIsActive(normalized, 123)).toBe(false);
  });
});
