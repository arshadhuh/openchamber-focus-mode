import { describe, expect, test } from 'bun:test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const HELPER = path.join(ROOT, 'helper', 'focus-guard-host.exe');

type Frame = Record<string, any>;

class NativeClient {
  child: ChildProcess;
  buffer = Buffer.alloc(0);
  frames: Frame[] = [];
  waiters: Array<() => void> = [];
  exited = false;

  constructor(env: NodeJS.ProcessEnv) {
    this.child = spawn(HELPER, ['native'], { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.child.stdout!.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.drain();
    });
    this.child.on('exit', () => {
      this.exited = true;
      this.notify();
    });
  }

  private notify() {
    const pending = this.waiters.splice(0);
    for (const waiter of pending) waiter();
  }

  private drain() {
    while (this.buffer.length >= 4) {
      const length = this.buffer.readInt32LE(0);
      if (length < 0 || length > 1024 * 1024) return;
      if (this.buffer.length < 4 + length) return;
      const payload = this.buffer.subarray(4, 4 + length).toString('utf8');
      this.buffer = this.buffer.subarray(4 + length);
      this.frames.push(JSON.parse(payload) as Frame);
      this.notify();
    }
  }

  send(value: unknown) {
    const payload = Buffer.from(JSON.stringify(value), 'utf8');
    const prefix = Buffer.alloc(4);
    prefix.writeInt32LE(payload.length, 0);
    this.child.stdin!.write(Buffer.concat([prefix, payload]));
  }

  async next(timeoutMs = 3000): Promise<Frame> {
    const deadline = Date.now() + timeoutMs;
    while (this.frames.length === 0) {
      if (this.exited) throw new Error('Native host exited unexpectedly');
      const wait = Math.max(5, Math.min(100, deadline - Date.now()));
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, wait);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
      if (Date.now() > deadline) throw new Error('Timed out waiting for a native host message');
    }
    return this.frames.shift()!;
  }

  close() {
    try {
      this.child.stdin!.end();
    } catch {
      // Ignore.
    }
    try {
      this.child.kill();
    } catch {
      // Ignore.
    }
  }
}

function runHelper(mode: string, env: NodeJS.ProcessEnv): Record<string, any> {
  const out = execFileSync(HELPER, [mode], { env, encoding: 'utf8', windowsHide: true });
  return JSON.parse(out.trim()) as Record<string, any>;
}

describe('Focus Mode helper native protocol', () => {
  test('defaults to a 4-hour lock', () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'fm-default-'));
    try {
      const env: NodeJS.ProcessEnv = { ...process.env, FOCUS_MODE_DATA_DIR: dataDir };
      delete env.FOCUS_MODE_DURATION_MS;
      const status = runHelper('status', env);
      expect(status.state.durationMs).toBe(4 * 60 * 60 * 1000);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test('pushes start and end to both Chrome and Edge guards without polling', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'fm-native-'));
    const env = {
      ...process.env,
      FOCUS_MODE_DATA_DIR: dataDir,
      FOCUS_MODE_NO_TASK: '1',
      FOCUS_MODE_DURATION_MS: '1600',
    };
    const chrome = new NativeClient(env);
    const edge = new NativeClient(env);
    try {
      chrome.send({ type: 'hello', browser: 'chrome', extVersion: '1.0.0' });
      edge.send({ type: 'hello', browser: 'edge', extVersion: '1.0.0' });

      const firstChrome = await chrome.next();
      const firstEdge = await edge.next();
      expect(firstChrome.type).toBe('state');
      expect(firstEdge.type).toBe('state');
      expect(firstChrome.state.active).toBe(false);
      expect(firstEdge.state.active).toBe(false);

      // The hello made each host write a guard marker the strip can read.
      const chromeMarker = JSON.parse(readFileSync(path.join(dataDir, 'guards', 'chrome.json'), 'utf8'));
      const edgeMarker = JSON.parse(readFileSync(path.join(dataDir, 'guards', 'edge.json'), 'utf8'));
      expect(chromeMarker.browser).toBe('chrome');
      expect(edgeMarker.browser).toBe('edge');
      expect(chromeMarker.lastSeenAt).toBeGreaterThan(0);

      const started = runHelper('start', env);
      expect(started.ok).toBe(true);
      expect(started.changed).toBe(true);
      expect(started.state.active).toBe(true);

      const activeChrome = await chrome.next();
      const activeEdge = await edge.next();
      expect(activeChrome.state.active).toBe(true);
      expect(activeEdge.state.active).toBe(true);
      expect(activeChrome.state.sessionId).toBe(started.state.sessionId);
      expect(activeEdge.state.sessionId).toBe(started.state.sessionId);

      // A second start is ignored and pushes nothing new.
      const repeat = runHelper('start', env);
      expect(repeat.changed).toBe(false);
      expect(repeat.state.endsAt).toBe(started.state.endsAt);

      // At endsAt the hosts finalize the lock by themselves and push the unlocked state.
      const endedChrome = await chrome.next(4000);
      const endedEdge = await edge.next(4000);
      expect(endedChrome.state.active).toBe(false);
      expect(endedEdge.state.active).toBe(false);
      expect(endedChrome.state.endedAt).toBeGreaterThanOrEqual(started.state.endsAt);
      expect(endedEdge.state.sessionId).toBe(started.state.sessionId);

      // External finalize after a new start wakes both hosts too.
      const second = runHelper('start', env);
      expect(second.state.sessionId).not.toBe(started.state.sessionId);
      await chrome.next();
      await edge.next();
      const finalized = runHelper('finalize', env);
      expect(finalized.changed).toBe(false); // not due yet
      const finalChrome = await chrome.next(4000);
      expect(finalChrome.state.active).toBe(false);
      chrome.close();
      edge.close();
      expect(existsSync(path.join(dataDir, 'state.json'))).toBe(true);
    } finally {
      chrome.close();
      edge.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 15000);
});
