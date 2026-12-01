import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { explainStartFailure, startServer } from './server';

describe('explainStartFailure', () => {
  it('names a busy port, on every system’s wording', () => {
    expect(explainStartFailure('Error: listen tcp 127.0.0.1:11434: bind: address already in use', 1, '127.0.0.1:11434')).toMatch(/Another program is already using port 11434/);
    expect(explainStartFailure('bind: Only one usage of each socket address (protocol/network address/port) is normally permitted.', 1, '127.0.0.1:11434')).toMatch(
      /port 11434/,
    );
  });

  it('names a refused permission, or quotes the last line', () => {
    expect(explainStartFailure('open C:\\x: Access is denied.', 1, '127.0.0.1:11434')).toMatch(/refused permission/);
    expect(explainStartFailure('starting\nError: no space left on device\n', 2, '127.0.0.1:11434')).toBe('Ollama stopped as it started (exit code 2): Error: no space left on device.');
  });
});

/** Fake `ollama` programs, run with Node: `node <script> serve`. */
describe('startServer', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'insectoids-serve-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const script = (name: string, body: string): string => {
    const f = join(dir, name);
    writeFileSync(f, body);
    return f;
  };

  it('starts a server, waits for it to answer, passes OLLAMA_HOST, and stops it', async () => {
    const f = script(
      'ok.cjs',
      `const http = require('node:http');
       if (process.argv[2] !== 'serve') process.exit(9);
       const [h, p] = process.env.OLLAMA_HOST.split(':');
       http.createServer((q, r) => r.end(JSON.stringify({ version: '0.40.13' }))).listen(Number(p), h);`,
    );
    const net = await import('node:net');
    const port = await new Promise<number>((r) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const p = (s.address() as { port: number }).port;
        s.close(() => r(p));
      });
    });
    const host = `127.0.0.1:${port}`;
    const probe = async (): Promise<string | null> => {
      try {
        const res = await fetch(`http://${host}/api/version`);
        return ((await res.json()) as { version: string }).version;
      } catch {
        return null;
      }
    };
    const res = await startServer({ file: process.execPath, args: [f], env: {} }, host, { probe, timeoutMs: 10_000 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.version).toBe('0.40.13');
    await res.handle.stop();
    await res.handle.exited;
    expect(await probe()).toBeNull();
  });

  it('explains a server that exits at once (the port is taken)', async () => {
    const f = script('busy.cjs', `console.error('Error: listen tcp 127.0.0.1:11434: bind: address already in use'); process.exit(1);`);
    const res = await startServer({ file: process.execPath, args: [f], env: {} }, '127.0.0.1:11434', { probe: async () => null, timeoutMs: 10_000 });
    expect(res).toEqual({ ok: false, why: expect.stringMatching(/Another program is already using port 11434/) });
  });

  it('stops a server that never answers, and says so', async () => {
    const f = script('silent.cjs', `console.error('loading something slow'); setInterval(() => {}, 1000);`);
    const res = await startServer({ file: process.execPath, args: [f], env: {} }, '127.0.0.1:1', { probe: async () => null, timeoutMs: 1_500 });
    expect(res).toEqual({ ok: false, why: expect.stringMatching(/didn't answer within 2 seconds, so it was stopped\. It last said: loading something slow/) });
  });

  it('explains a program that is missing', async () => {
    const res = await startServer({ file: join(dir, 'no-such-ollama.exe'), args: [], env: {} }, '127.0.0.1:1', { probe: async () => null, timeoutMs: 5_000 });
    expect(res).toEqual({ ok: false, why: expect.stringMatching(/^Ollama couldn't be started \(/) });
  });
});
