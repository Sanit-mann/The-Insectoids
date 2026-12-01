import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { type Server, createServer } from 'node:http';
import { type AddressInfo, createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/**
 * A fake Ollama release for e2e (Phase 5 A3), served on 127.0.0.1 (INSECTOIDS_E2E_OLLAMA_RELEASE):
 * - `/release.json`: the release the app pins under e2e (same shape as its pinned table, with `runWithNode`);
 * - `/sha256sum.txt` and the archive, a real .tgz made with the system's tar, holding a fake `ollama`: a Node script
 *   that, run as `serve`, answers `/api/version` on OLLAMA_HOST like Ollama does.
 * Nothing is downloaded from the internet, and the user's real Ollama (127.0.0.1:11434) is never touched.
 */

export const FAKE_SCRIPT = 'ollama-fake.cjs';
export const ARCHIVE = 'ollama-e2e.tgz';

/** The fake `ollama` in the archive: the full fake API (fake-ollama-server.cjs), with this release's defaults. */
const FAKE_SERVER_SOURCE = readFileSync(fileURLToPath(new URL('./fake-ollama-server.cjs', import.meta.url)), 'utf8');
function fakeOllamaSource(version: string, fail: boolean): string {
  const lines = [`process.env.FAKE_OLLAMA_VERSION = process.env.FAKE_OLLAMA_VERSION || ${JSON.stringify(version)};`];
  if (fail) lines.push("process.env.FAKE_OLLAMA_FAIL_START = '1';");
  return FAKE_SERVER_SOURCE.replace("'use strict';", ["'use strict';", ...lines].join('\n'));
}

const { createFakeOllama } = createRequire(import.meta.url)('./fake-ollama-server.cjs') as {
  createFakeOllama: (env: Record<string, string>) => { server: Server };
};

const systemTar = (): string => (process.platform === 'win32' ? join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe') : process.platform === 'darwin' ? '/usr/bin/tar' : 'tar');
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

export async function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createNetServer().listen(0, '127.0.0.1', () => {
      const port = (s.address() as AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

export interface ReleaseOptions {
  /** The version the fake `ollama` reports (default 0.40.13). */
  version?: string;
  /** The fake `ollama` fails to start as if the port were taken. */
  failToStart?: boolean;
  /** The pinned SHA-256 (and the checksum list) name a different file than the one served. */
  wrongChecksum?: boolean;
  /** The first archive request is cut off part-way (the next one may resume with a Range). */
  dropFirstDownload?: boolean;
}

export interface FakeRelease {
  base: string;
  archiveBytes: number;
  /** The Range headers the archive requests carried (undefined = from the start). */
  archiveRanges: (string | undefined)[];
  close(): Promise<void>;
}

export async function startFakeRelease(o: ReleaseOptions = {}): Promise<FakeRelease> {
  const work = mkdtempSync(join(tmpdir(), 'insectoids-e2e-ollama-release-'));
  const src = join(work, 'src');
  mkdirSync(join(src, 'lib'), { recursive: true });
  writeFileSync(join(src, FAKE_SCRIPT), fakeOllamaSource(o.version ?? '0.40.13', o.failToStart === true));
  // Padding so the archive is big enough to be cut off part-way.
  writeFileSync(join(src, 'lib', 'runner.bin'), Buffer.from(Array.from({ length: 400_000 }, (_, i) => (i * 7919) % 256)));
  const archivePath = join(work, ARCHIVE);
  execFileSync(systemTar(), ['-c', '-z', '-f', archivePath, '-C', src, FAKE_SCRIPT, 'lib']);
  const archive = readFileSync(archivePath);
  const pinned = o.wrongChecksum ? sha(Buffer.concat([archive, Buffer.from('x')])) : sha(archive);

  const ranges: (string | undefined)[] = [];
  let dropped = false;
  let base = '';
  const server: Server = createServer((req, res) => {
    const url = req.url ?? '';
    if (url === '/release.json') {
      const key = `${process.platform}-${process.arch}`;
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          version: '0.40.13',
          licence: 'MIT',
          page: `${base}/page`,
          downloadBase: base,
          sumsName: 'sha256sum.txt',
          runWithNode: true,
          builds: { [key]: { assets: [{ name: ARCHIVE, bytes: archive.length, sha256: pinned, format: 'tgz' }], binary: FAKE_SCRIPT, installedBytes: 2_000_000 } },
        }),
      );
      return;
    }
    if (url === '/sha256sum.txt') {
      res.end(`${pinned}  ./${ARCHIVE}\n${'0'.repeat(64)}  ./OllamaSetup.exe\n`);
      return;
    }
    if (url === `/${ARCHIVE}`) {
      ranges.push(req.headers.range);
      const m = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
      if (m) {
        const from = Number(m[1]);
        res.writeHead(206, { 'content-range': `bytes ${from}-${archive.length - 1}/${archive.length}`, 'content-length': archive.length - from });
        res.end(archive.subarray(from));
        return;
      }
      if (o.dropFirstDownload && !dropped) {
        dropped = true;
        res.writeHead(200, { 'content-length': archive.length });
        res.write(archive.subarray(0, Math.floor(archive.length / 2)), () => setTimeout(() => res.destroy(), 50));
        return;
      }
      res.writeHead(200, { 'content-length': archive.length });
      res.end(archive);
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    archiveBytes: archive.length,
    archiveRanges: ranges,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => {
          rmSync(work, { recursive: true, force: true });
          r();
        });
      }),
  };
}

/**
 * A stand-in for the user's own Ollama, already running on the address: the full fake API (fake-ollama-server.cjs)
 * in-process. `env` steers it like the FAKE_OLLAMA_* variables (e.g. models already there).
 */
export async function startUserOllama(port: number, version: string, env: Record<string, string> = {}): Promise<{ close(): Promise<void> }> {
  const { server } = createFakeOllama({ FAKE_OLLAMA_VERSION: version, ...env });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  return {
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

/** What answers on the address now: its version, or null. */
export async function versionAt(port: number): Promise<string | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/version`, { signal: AbortSignal.timeout(2_000) });
    return ((await res.json()) as { version: string }).version;
  } catch {
    return null;
  }
}
