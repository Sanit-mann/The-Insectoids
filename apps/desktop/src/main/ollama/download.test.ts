import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DownloadError, fetchFile, fetchText, githubOnly } from './download';

const loopback = (u: URL): boolean => u.protocol === 'http:' && u.hostname === '127.0.0.1';
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

const BODY = Buffer.alloc(300_000, 0);
for (let i = 0; i < BODY.length; i++) BODY[i] = (i * 31) % 251;

interface Fake {
  base: string;
  ranges: (string | undefined)[];
  /** What the next request does. */
  mode: 'ok' | 'drop-half' | 'ignore-range' | 'stall' | 'bigger' | 'redirect-away';
  close(): Promise<void>;
}

async function fakeServer(): Promise<Fake> {
  const fake = { ranges: [] as (string | undefined)[], mode: 'ok' as Fake['mode'] } as Fake;
  const server: Server = createServer((req, res) => {
    fake.ranges.push(req.headers.range);
    if (req.url === '/sums.txt') {
      res.end(`${sha(BODY)}  ./file.bin\n`);
      return;
    }
    if (fake.mode === 'redirect-away') {
      res.writeHead(302, { location: 'https://example.com/file.bin' }).end();
      return;
    }
    if (fake.mode === 'stall') {
      res.writeHead(200, { 'content-length': BODY.length });
      res.write(BODY.subarray(0, 1000));
      return; // never ends
    }
    if (fake.mode === 'bigger') {
      res.writeHead(200);
      res.end(Buffer.concat([BODY, Buffer.alloc(10)]));
      return;
    }
    const m = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
    if (m && fake.mode !== 'ignore-range') {
      const from = Number(m[1]);
      res.writeHead(206, { 'content-range': `bytes ${from}-${BODY.length - 1}/${BODY.length}` });
      res.end(BODY.subarray(from));
      return;
    }
    if (fake.mode === 'drop-half') {
      res.writeHead(200, { 'content-length': BODY.length });
      // Cut the connection a moment after the first half has gone out: cut at once, Linux and macOS can drop the
      // half too, and then there's nothing to resume from (seen on CI, 2026-12-08).
      res.write(BODY.subarray(0, 120_000), () => setTimeout(() => res.destroy(), 150));
      return;
    }
    res.writeHead(200);
    res.end(BODY);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  fake.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = () =>
    new Promise((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
  return fake;
}

let dir: string;
let fake: Fake;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'insectoids-ollama-dl-'));
  fake = await fakeServer();
});
afterEach(async () => {
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
});

const opts = (over: Partial<Parameters<typeof fetchFile>[0]> = {}): Parameters<typeof fetchFile>[0] => ({
  url: `${fake.base}/file.bin`,
  target: join(dir, 'file.bin'),
  bytes: BODY.length,
  sha256: sha(BODY),
  allowed: loopback,
  ...over,
});

describe('fetchFile', () => {
  it('downloads, checks the SHA-256 and moves the file into place', async () => {
    const seen: number[] = [];
    const file = await fetchFile(opts({ onProgress: (n) => seen.push(n) }));
    expect(readFileSync(file).equals(BODY)).toBe(true);
    expect(existsSync(`${file}.part`)).toBe(false);
    expect(seen.at(-1)).toBe(BODY.length);
  });

  it('resumes an interrupted download with a Range request', async () => {
    fake.mode = 'drop-half';
    await expect(fetchFile(opts())).rejects.toThrow(/continues where it stopped/);
    const partSize = statSync(join(dir, 'file.bin.part')).size;
    expect(partSize).toBeGreaterThan(0);
    expect(partSize).toBeLessThan(BODY.length);
    fake.mode = 'ok';
    const file = await fetchFile(opts());
    expect(fake.ranges.at(-1)).toBe(`bytes=${partSize}-`);
    expect(readFileSync(file).equals(BODY)).toBe(true);
  });

  it('starts over when the server ignores the range', async () => {
    writeFileSync(join(dir, 'file.bin.part'), BODY.subarray(0, 5000));
    fake.mode = 'ignore-range';
    const file = await fetchFile(opts());
    expect(readFileSync(file).equals(BODY)).toBe(true);
  });

  it('refuses a file whose checksum does not match, and deletes it', async () => {
    await expect(fetchFile(opts({ sha256: 'f'.repeat(64) }))).rejects.toThrow(/doesn't match its checksum/);
    expect(existsSync(join(dir, 'file.bin.part'))).toBe(false);
    expect(existsSync(join(dir, 'file.bin'))).toBe(false);
  });

  it('keeps a finished file that already matches, without downloading again', async () => {
    writeFileSync(join(dir, 'file.bin'), BODY);
    await fetchFile(opts());
    expect(fake.ranges).toHaveLength(0);
  });

  it('refuses a file larger than expected', async () => {
    fake.mode = 'bigger';
    await expect(fetchFile(opts())).rejects.toThrow(/larger than expected/);
    expect(existsSync(join(dir, 'file.bin.part'))).toBe(false);
  });

  it('refuses hosts that are not allowed, also after a redirect', async () => {
    await expect(fetchFile(opts({ allowed: githubOnly }))).rejects.toThrow(/Refused to download from 127\.0\.0\.1/);
    fake.mode = 'redirect-away';
    await expect(fetchFile(opts())).rejects.toThrow(/Refused to download from example\.com/);
  });

  it('stops a download that makes no progress, keeping the part to resume', async () => {
    fake.mode = 'stall';
    await expect(fetchFile(opts({ stallTimeoutMs: 300 }))).rejects.toThrow(/stopped making progress/);
    expect(statSync(join(dir, 'file.bin.part')).size).toBe(1000);
  });

  it('cancels on the signal, marked as cancelled, keeping the part', async () => {
    fake.mode = 'stall';
    const ac = new AbortController();
    const p = fetchFile(opts({ signal: ac.signal, stallTimeoutMs: 10_000 }));
    setTimeout(() => ac.abort(), 200);
    const err = (await p.catch((e: unknown) => e)) as DownloadError;
    expect(err).toBeInstanceOf(DownloadError);
    expect(err.cancelled).toBe(true);
    expect(existsSync(join(dir, 'file.bin.part'))).toBe(true);
  });
});

describe('fetchText and githubOnly', () => {
  it('reads a small text file', async () => {
    expect(await fetchText(`${fake.base}/sums.txt`, { allowed: loopback })).toContain('./file.bin');
  });

  it('allows only https from GitHub release hosts', () => {
    expect(githubOnly(new URL('https://github.com/ollama/ollama/releases/download/v1/x.zip'))).toBe(true);
    expect(githubOnly(new URL('https://release-assets.githubusercontent.com/x'))).toBe(true);
    expect(githubOnly(new URL('http://github.com/x'))).toBe(false);
    expect(githubOnly(new URL('https://github.com.evil.example/x'))).toBe(false);
    expect(githubOnly(new URL('https://ollama.com/download'))).toBe(false);
  });
});
