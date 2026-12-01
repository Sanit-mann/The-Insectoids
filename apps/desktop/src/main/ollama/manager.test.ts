import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import type { OllamaState } from '@insectoids/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type OllamaDeps, OllamaManager, findUserOllama, parseVersionOutput } from './manager';
import type { OllamaRelease } from './release';
import type { ServeSpec, StartResult } from './server';

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const ARCHIVE = Buffer.from('pretend this is ollama-windows-amd64.zip');
const ROCM = Buffer.from('pretend these are the ROCm libraries');

const release = (over: Partial<OllamaRelease> = {}): OllamaRelease => ({
  version: '0.40.13',
  licence: 'MIT',
  page: 'https://github.com/ollama/ollama/releases/tag/v0.40.13',
  downloadBase: 'https://github.com/ollama/ollama/releases/download/v0.40.13',
  sumsName: 'sha256sum.txt',
  builds: {
    'win32-x64': { assets: [{ name: 'ollama-windows-amd64.zip', bytes: ARCHIVE.length, sha256: sha(ARCHIVE), format: 'zip' }], binary: 'ollama.exe', installedBytes: 3_400_000_000 },
    'win32-x64-rocm': {
      assets: [
        { name: 'ollama-windows-amd64.zip', bytes: ARCHIVE.length, sha256: sha(ARCHIVE), format: 'zip' },
        { name: 'ollama-windows-amd64-rocm.zip', bytes: ROCM.length, sha256: sha(ROCM), format: 'zip' },
      ],
      binary: 'ollama.exe',
      installedBytes: 4_000_000_000,
    },
  },
  ...over,
});

/** A fake world: what answers on the Ollama address, what the release server serves, what was started. */
interface World {
  /** What /api/version answers: a version, 'other' (not Ollama), or null (nobody). */
  answering: string | 'other' | null;
  files: Map<string, Buffer>;
  sums: string;
  requests: string[];
  started: ServeSpec[];
  stopped: number;
  /** What a start does: answer with this version, or fail with this reason. */
  startAs: { version: string } | { why: string };
  unpacked: { archive: string; dest: string }[];
  /** What the fake archive contains (the program's name), or null for an archive without it. */
  unpackMakes: string | null;
  signature: { ok: boolean; why: string | null } | null;
  signatureChecks: string[];
  userProgram: string | null;
  userVersion: string | null;
  free: number | null;
  amd: boolean;
  /** Ends the download after this many bytes (simulates a dropped connection). */
  dropAfter: number | null;
  states: OllamaState[];
}

let dir: string;
let w: World;

const sumsFor = (...pairs: [string, Buffer][]): string => pairs.map(([n, b]) => `${sha(b)}  ./${n}`).join('\n');

function fakeFetch(world: World): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    world.requests.push(url);
    if (url.endsWith('/api/version')) {
      if (world.answering === null) throw new TypeError('fetch failed: ECONNREFUSED');
      if (world.answering === 'other') return new Response('<html>hello</html>', { status: 200 });
      return Response.json({ version: world.answering });
    }
    if (url.endsWith('/sha256sum.txt')) return new Response(world.sums);
    const name = url.split('/').pop()!;
    const body = world.files.get(name);
    if (!body) return new Response('not found', { status: 404 });
    const range = /bytes=(\d+)-/.exec(String((init?.headers as Record<string, string> | undefined)?.['range'] ?? ''));
    const from = range ? Number(range[1]) : 0;
    const part = body.subarray(from);
    if (world.dropAfter !== null) {
      const cut = part.subarray(0, world.dropAfter);
      let sent = false;
      const stream = new ReadableStream<Uint8Array>({
        // The bytes go out first; the connection drops on the next read.
        pull(c) {
          if (sent) c.error(new Error('socket hang up'));
          else c.enqueue(new Uint8Array(cut));
          sent = true;
        },
      });
      return new Response(stream, { status: 200 });
    }
    return new Response(new Uint8Array(part), { status: from ? 206 : 200 });
  }) as typeof fetch;
}

function deps(over: Partial<OllamaDeps> = {}): OllamaDeps {
  return {
    platform: 'win32',
    arch: 'x64',
    env: {},
    appDir: join(dir, 'ollama'),
    host: '127.0.0.1:11434',
    release: async () => release(),
    allowed: (u) => u.hostname === 'github.com',
    fetch: fakeFetch(w),
    amdGpu: async () => w.amd,
    freeBytes: async () => w.free,
    findUserProgram: async () => w.userProgram,
    programVersion: async () => w.userVersion,
    start: async (spec): Promise<StartResult> => {
      w.started.push(spec);
      if ('why' in w.startAs) return { ok: false, why: w.startAs.why };
      w.answering = w.startAs.version;
      let end: (c: number | null) => void = () => undefined;
      const exited = new Promise<number | null>((r) => {
        end = r;
      });
      return {
        ok: true,
        version: w.startAs.version,
        handle: {
          pid: 1234,
          exited,
          stop: async () => {
            w.stopped++;
            w.answering = null;
            end(0);
          },
        },
      };
    },
    unpack: async (archive, _format, dest) => {
      w.unpacked.push({ archive, dest });
      if (w.unpackMakes) writeFileSync(join(dest, w.unpackMakes), 'program');
    },
    checkSignature: async (file) => {
      w.signatureChecks.push(file);
      return w.signature ?? { ok: true, why: null };
    },
    nodePath: '/path/to/electron',
    onChange: (s) => w.states.push(s),
    now: () => 1_000,
    ...over,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'insectoids-ollama-'));
  w = {
    answering: null,
    files: new Map([
      ['ollama-windows-amd64.zip', ARCHIVE],
      ['ollama-windows-amd64-rocm.zip', ROCM],
    ]),
    sums: sumsFor(['ollama-windows-amd64.zip', ARCHIVE], ['ollama-windows-amd64-rocm.zip', ROCM], ['OllamaSetup.exe', Buffer.from('x')]),
    requests: [],
    started: [],
    stopped: 0,
    startAs: { version: '0.40.13' },
    unpacked: [],
    unpackMakes: 'ollama.exe',
    signature: null,
    signatureChecks: [],
    userProgram: null,
    userVersion: null,
    free: 500e9,
    amd: false,
    dropAfter: null,
    states: [],
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const appCopy = (version: string): void => {
  mkdirSync(join(dir, 'ollama', version), { recursive: true });
  writeFileSync(join(dir, 'ollama', version, 'ollama.exe'), 'program');
};

describe('finding Ollama', () => {
  it('uses a running Ollama that is new enough as it is, and never stops it', async () => {
    w.answering = '0.40.19';
    const m = new OllamaManager(deps());
    const s = await m.recheck();
    expect(s).toMatchObject({ status: 'running', source: 'user', version: '0.40.19', canStop: false, offer: null, url: 'http://127.0.0.1:11434' });
    expect(s.message).toMatch(/uses it as it is/);
    await m.stop();
    await m.shutdown();
    expect(w.stopped).toBe(0);
  });

  it('asks the user to update their own Ollama when it is too old (no download offered)', async () => {
    w.answering = '0.12.3';
    const s = await new OllamaManager(deps()).recheck();
    expect(s).toMatchObject({ status: 'too-old', source: 'user', version: '0.12.3', offer: null });
    expect(s.message).toMatch(/needs 0\.40\.13 or newer\. Update Ollama/);
  });

  it('says so when something else answers where Ollama should be', async () => {
    w.answering = 'other';
    const s = await new OllamaManager(deps()).recheck();
    expect(s).toMatchObject({ status: 'error', offer: null });
    expect(s.message).toMatch(/Another program is answering on 127\.0\.0\.1:11434/);
  });

  it('finds an installed but stopped Ollama of the user, starts it on request, and stops only that', async () => {
    w.userProgram = 'C:\\Users\\me\\AppData\\Local\\Programs\\Ollama\\ollama.exe';
    w.userVersion = '0.40.19';
    w.startAs = { version: '0.40.19' };
    const m = new OllamaManager(deps());
    expect(await m.recheck()).toMatchObject({ status: 'stopped', source: 'user', version: '0.40.19', canStart: true, offer: null });
    const s = await m.start();
    expect(w.started).toEqual([{ file: w.userProgram, args: [], env: {} }]);
    expect(s).toMatchObject({ status: 'running', source: 'user', canStop: true });
    expect(s.message).toMatch(/started by the app; it stops when the app quits/);
    await m.shutdown();
    expect(w.stopped).toBe(1);
  });

  it('refuses to start an installed Ollama that is too old', async () => {
    w.userProgram = '/usr/local/bin/ollama';
    w.userVersion = '0.5.0';
    const m = new OllamaManager(deps());
    expect(await m.recheck()).toMatchObject({ status: 'too-old', source: 'user', canStart: false });
    await m.start();
    expect(w.started).toHaveLength(0);
  });

  it('finds the app’s own copy and starts it from its folder', async () => {
    appCopy('0.40.13');
    const m = new OllamaManager(deps());
    expect(await m.recheck()).toMatchObject({ status: 'stopped', source: 'app', version: '0.40.13', canStart: true });
    const s = await m.ensureRunning();
    expect(w.started[0]).toEqual({ file: join(dir, 'ollama', '0.40.13', 'ollama.exe'), args: [], env: {} });
    expect(s).toMatchObject({ status: 'running', source: 'app', canStop: true });
    expect(await m.stop()).toMatchObject({ status: 'stopped', source: 'app' });
    expect(w.stopped).toBe(1);
  });

  it('offers to update the app’s own copy when it is older than the pinned version', async () => {
    appCopy('0.30.1');
    const s = await new OllamaManager(deps()).recheck();
    expect(s).toMatchObject({ status: 'too-old', source: 'app', version: '0.30.1', canStart: false });
    expect(s.offer?.version).toBe('0.40.13');
    expect(s.message).toMatch(/Update it to 0\.40\.13/);
  });

  it('offers to fetch Ollama when there is none, naming version, size, licence, source and folder', async () => {
    const s = await new OllamaManager(deps()).recheck();
    expect(s.status).toBe('missing');
    expect(s.offer).toEqual({
      version: '0.40.13',
      downloadBytes: ARCHIVE.length,
      installedBytes: 3_400_000_000,
      licence: 'MIT',
      source: 'https://github.com/ollama/ollama/releases/tag/v0.40.13',
      folder: join(dir, 'ollama', '0.40.13'),
      files: ['ollama-windows-amd64.zip'],
      freeBytes: 500e9,
      enoughSpace: true,
    });
    expect(s.message).toMatch(/can fetch Ollama 0\.40\.13 \(0\.0 GB download, MIT licence\)/);
    expect(w.requests.filter((u) => !u.endsWith('/api/version'))).toEqual([]); // looking downloads nothing
  });

  it('includes the ROCm add-on for a usable AMD card', async () => {
    w.amd = true;
    const s = await new OllamaManager(deps()).recheck();
    expect(s.offer?.files).toEqual(['ollama-windows-amd64.zip', 'ollama-windows-amd64-rocm.zip']);
    expect(s.offer?.downloadBytes).toBe(ARCHIVE.length + ROCM.length);
  });

  it('says when there is too little space, and then fetches nothing', async () => {
    w.free = 2e9;
    const m = new OllamaManager(deps());
    const s = await m.recheck();
    expect(s).toMatchObject({ status: 'missing', offer: { enoughSpace: false } });
    expect(s.message).toMatch(/isn't enough free space/);
    await m.fetch();
    expect(w.requests.some((u) => u.endsWith('.zip'))).toBe(false);
  });

  it('has no offer where there is no portable build', async () => {
    const s = await new OllamaManager(deps({ platform: 'freebsd' })).recheck();
    expect(s).toMatchObject({ status: 'unsupported', offer: null });
    expect(s.message).toMatch(/Install it yourself from ollama\.com/);
  });
});

describe('fetching Ollama (after the user said yes)', () => {
  it('downloads, checks, unpacks into a temporary folder, checks the signature, moves it into place and starts it', async () => {
    const m = new OllamaManager(deps());
    const s = await m.fetch();
    const final = join(dir, 'ollama', '0.40.13');
    expect(w.unpacked).toEqual([{ archive: join(dir, 'ollama', 'downloads', 'ollama-windows-amd64.zip'), dest: `${final}.unpacking` }]);
    expect(w.signatureChecks).toEqual([join(`${final}.unpacking`, 'ollama.exe')]);
    expect(existsSync(join(final, 'ollama.exe'))).toBe(true);
    expect(existsSync(`${final}.unpacking`)).toBe(false);
    expect(existsSync(join(dir, 'ollama', 'downloads'))).toBe(false);
    expect(w.started).toEqual([{ file: join(final, 'ollama.exe'), args: [], env: {} }]);
    expect(s).toMatchObject({ status: 'running', source: 'app', version: '0.40.13', canStop: true, progress: null });
    const statuses = w.states.map((x) => x.status);
    expect(statuses).toEqual(expect.arrayContaining(['downloading', 'unpacking', 'verifying', 'starting', 'running']));
    expect(statuses.indexOf('downloading')).toBeLessThan(statuses.indexOf('unpacking'));
    const last = w.states.filter((x) => x.status === 'downloading').pop();
    expect(last?.progress).toEqual({ received: ARCHIVE.length, total: ARCHIVE.length });
  });

  it('downloads only from the release; never the installer listed next to it', async () => {
    await new OllamaManager(deps()).fetch();
    const downloads = w.requests.filter((u) => !u.endsWith('/api/version'));
    expect(downloads).toEqual(['https://github.com/ollama/ollama/releases/download/v0.40.13/sha256sum.txt', 'https://github.com/ollama/ollama/releases/download/v0.40.13/ollama-windows-amd64.zip']);
  });

  it('refuses a download whose checksum does not match: nothing installed, nothing started', async () => {
    w.files.set('ollama-windows-amd64.zip', Buffer.from('pretend this is ollama-windows-amd64.zap'));
    const s = await new OllamaManager(deps()).fetch();
    expect(s.status).toBe('error');
    expect(s.message).toMatch(/doesn't match its checksum, so it was deleted and nothing was installed/);
    expect(s.offer).not.toBeNull(); // the user can try again
    expect(w.unpacked).toHaveLength(0);
    expect(w.started).toHaveLength(0);
    expect(readdirSync(join(dir, 'ollama')).filter((n) => n !== 'downloads')).toEqual([]);
  });

  it('refuses before downloading when the release’s checksum list disagrees with the pinned one', async () => {
    w.sums = sumsFor(['ollama-windows-amd64.zip', Buffer.from('something else')]);
    const s = await new OllamaManager(deps()).fetch();
    expect(s.status).toBe('error');
    expect(s.message).toMatch(/checksum list doesn't agree/);
    expect(w.requests.some((u) => u.endsWith('.zip'))).toBe(false);
  });

  it('resumes an interrupted download from where it stopped', async () => {
    w.dropAfter = 10;
    const m = new OllamaManager(deps());
    const first = await m.fetch();
    expect(first.status).toBe('error');
    expect(first.message).toMatch(/continues where it stopped/);
    expect(existsSync(join(dir, 'ollama', 'downloads', 'ollama-windows-amd64.zip.part'))).toBe(true);
    w.dropAfter = null;
    const fetchSpy: string[] = [];
    const base = fakeFetch(w);
    const m2 = new OllamaManager(
      deps({
        fetch: (async (input: string | URL | Request, init?: RequestInit) => {
          fetchSpy.push(String((init?.headers as Record<string, string> | undefined)?.['range'] ?? ''));
          return base(input, init);
        }) as typeof fetch,
      }),
    );
    expect((await m2.fetch()).status).toBe('running');
    expect(fetchSpy).toContain('bytes=10-');
  });

  it('removes the temporary folder when the signature is not Ollama’s', async () => {
    w.signature = { ok: false, why: "Ollama's program is signed by \"Evil\", not Ollama Inc., so it wasn't installed." };
    const s = await new OllamaManager(deps()).fetch();
    expect(s).toMatchObject({ status: 'error', message: expect.stringMatching(/signed by "Evil"/) });
    expect(existsSync(join(dir, 'ollama', '0.40.13.unpacking'))).toBe(false);
    expect(existsSync(join(dir, 'ollama', '0.40.13'))).toBe(false);
    expect(w.started).toHaveLength(0);
  });

  it('skips the signature check where it does not apply', async () => {
    await new OllamaManager(deps({ checkSignature: null })).fetch();
    expect(w.signatureChecks).toHaveLength(0);
  });

  it('refuses an archive without Ollama’s program in it', async () => {
    w.unpackMakes = null;
    const s = await new OllamaManager(deps()).fetch();
    expect(s).toMatchObject({ status: 'error', message: expect.stringMatching(/didn't contain Ollama's program \(ollama\.exe\)/) });
    expect(existsSync(join(dir, 'ollama', '0.40.13'))).toBe(false);
  });

  it('explains a server that won’t start, and keeps the installed copy to try again', async () => {
    w.startAs = { why: 'Another program is already using port 11434, so Ollama couldn\'t start.' };
    const m = new OllamaManager(deps());
    const s = await m.fetch();
    expect(s).toMatchObject({ status: 'error', canStart: true, message: expect.stringMatching(/already using port 11434/) });
    expect(existsSync(join(dir, 'ollama', '0.40.13', 'ollama.exe'))).toBe(true);
    w.startAs = { version: '0.40.13' };
    expect(await m.start()).toMatchObject({ status: 'running', source: 'app' });
  });

  it('replaces the app’s older copy', async () => {
    appCopy('0.30.1');
    const s = await new OllamaManager(deps()).fetch();
    expect(s).toMatchObject({ status: 'running', version: '0.40.13' });
    expect(existsSync(join(dir, 'ollama', '0.30.1'))).toBe(false);
  });

  it('fetches nothing when Ollama is already running', async () => {
    w.answering = '0.40.19';
    const s = await new OllamaManager(deps()).fetch();
    expect(s.status).toBe('running');
    expect(w.requests.some((u) => u.endsWith('.zip') || u.endsWith('.txt'))).toBe(false);
  });

  it('runs the e2e fake program with Electron’s Node', async () => {
    const m = new OllamaManager(deps({ release: async () => ({ ...release(), runWithNode: true }) }));
    await m.fetch();
    expect(w.started[0]).toEqual({ file: '/path/to/electron', args: [join(dir, 'ollama', '0.40.13', 'ollama.exe')], env: { ELECTRON_RUN_AS_NODE: '1' } });
  });

  it('cancels a download: back to the offer, with the part kept', async () => {
    let release_: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release_ = r;
    });
    const base = fakeFetch(w);
    const m = new OllamaManager(
      deps({
        fetch: (async (input: string | URL | Request, init?: RequestInit) => {
          if (String(input).endsWith('.zip')) {
            const stream = new ReadableStream<Uint8Array>({
              async start(c) {
                c.enqueue(new Uint8Array(ARCHIVE.subarray(0, 5)));
                await gate;
                c.error(new Error('aborted'));
              },
            });
            init?.signal?.addEventListener('abort', () => release_());
            return new Response(stream);
          }
          return base(input, init);
        }) as typeof fetch,
      }),
    );
    const p = m.fetch();
    await new Promise((r) => setTimeout(r, 50));
    m.cancel();
    const s = await p;
    expect(s.status).toBe('missing');
    expect(s.message).toMatch(/cancelled/);
    expect(s.offer).not.toBeNull();
    expect(existsSync(join(dir, 'ollama', 'downloads', 'ollama-windows-amd64.zip.part'))).toBe(true);
  });
});

describe('helpers', () => {
  it('reads `ollama --version` output, warnings and all', () => {
    expect(parseVersionOutput('Warning: could not connect to a running Ollama instance\nWarning: client version is 0.40.19\n')).toBe('0.40.19');
    expect(parseVersionOutput('ollama version is 0.40.19\n')).toBe('0.40.19');
    expect(parseVersionOutput('nothing useful')).toBeNull();
  });

  it('finds the user’s Ollama in its usual place or on PATH, with each system’s own paths', async () => {
    // A stand-in disk: these checks read the path rules of the system they're given, on any computer (CI runs Linux too).
    const on = (...files: string[]) => (f: string) => files.includes(f);
    const W = path.win32;
    const local = W.join('C:', 'Users', 'me', 'AppData', 'Local');
    const usual = W.join(local, 'Programs', 'Ollama', 'ollama.exe');
    expect(await findUserOllama('win32', { LOCALAPPDATA: local }, on(usual))).toBe(usual);
    const tools = W.join('D:', 'tools', 'bin');
    const onPath = W.join(tools, 'ollama.exe');
    expect(await findUserOllama('win32', { LOCALAPPDATA: W.join('C:', 'none'), PATH: `${W.join('C:', 'nothing')};${tools}` }, on(onPath))).toBe(onPath);
    expect(await findUserOllama('win32', { LOCALAPPDATA: W.join('C:', 'none'), PATH: '' }, on())).toBeNull();
    expect(await findUserOllama('darwin', {}, on('/opt/homebrew/bin/ollama'))).toBe('/opt/homebrew/bin/ollama');
    expect(await findUserOllama('linux', { PATH: '/home/me/bin:/usr/bin' }, on('/home/me/bin/ollama'))).toBe('/home/me/bin/ollama');
    expect(await findUserOllama('linux', { PATH: '' }, on())).toBeNull();
  });
});
