import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import path from 'node:path';
import { MIN_OLLAMA_VERSION, type OllamaOffer, type OllamaState, compareOllamaVersions, parseOllamaVersion } from '@insectoids/shared';
import { DownloadError, fetchFile, fetchText, githubOnly } from './download';
import { type ArchiveFormat, type OllamaBuild, type OllamaRelease, PINNED_OLLAMA, buildFor, downloadBytes, parseSums } from './release';
import { type ServeSpec, type ServerHandle, type StartResult, startServer } from './server';
import { type SignatureResult, checkSignature } from './signature';
import { unpackArchive } from './unpack';

/**
 * Ollama, found or fetched (Phase 5 A3). One place decides what Ollama this computer has and does the only things
 * the app may do with it: use a running one, start one that's installed, or (on the user's yes) fetch, check, unpack
 * and start the pinned portable build. It stops only what it started.
 *
 * The app's own copies live in `<userData>/ollama/<version>/`; downloads in `<userData>/ollama/downloads/` until
 * they are unpacked (a `.part` file resumes). A copy is unpacked into `<version>.unpacking` and renamed into place
 * only when every check passed, so nothing half-done is ever used.
 */

const DISK_HEADROOM = 1024 ** 3;
const PROBE_TIMEOUT_MS = 2_000;

export type Probe = { kind: 'ollama'; version: string } | { kind: 'other' } | { kind: 'none' };

export interface OllamaDeps {
  platform: NodeJS.Platform;
  arch: string;
  env: NodeJS.ProcessEnv;
  /** The app's own Ollama folder: `<userData>/ollama`. */
  appDir: string;
  /** host:port on loopback, e.g. 127.0.0.1:11434. */
  host: string;
  release: () => Promise<OllamaRelease>;
  /** Which download URLs are allowed (GitHub's release hosts; tests: their loopback server). */
  allowed: (url: URL) => boolean;
  fetch: typeof fetch;
  /** An AMD card Ollama can use (from the hardware check): picks the ROCm add-on. */
  amdGpu: () => Promise<boolean>;
  freeBytes: (dir: string) => Promise<number | null>;
  /** The user's own Ollama program, when installed (its path), else null. */
  findUserProgram: () => Promise<string | null>;
  /** `ollama --version` of a program that isn't running; null when it can't be read. */
  programVersion: (file: string) => Promise<string | null>;
  start: (spec: ServeSpec, host: string, probe: () => Promise<string | null>) => Promise<StartResult>;
  unpack: (archive: string, format: ArchiveFormat, dest: string) => Promise<void>;
  /** Windows: the Ollama Inc. signature check; null where it doesn't apply (other systems, e2e). */
  checkSignature: ((file: string) => Promise<SignatureResult>) | null;
  /** Electron's own program, to run the e2e fake `ollama` script with ELECTRON_RUN_AS_NODE. */
  nodePath: string;
  onChange: (s: OllamaState) => void;
  now: () => number;
  log?: (line: string) => void;
}

const gb = (n: number): string => `${(n / 1000 ** 3).toFixed(1)} GB`;

export class OllamaManager {
  readonly #d: OllamaDeps;
  #state: OllamaState;
  /** The Ollama the app started (its own copy or the user's program), if any. */
  #running: { handle: ServerHandle; source: 'app' | 'user' } | null = null;
  #busy: Promise<OllamaState> | null = null;
  #abort: AbortController | null = null;
  /** The user's program found by the last look (to start it). */
  #userProgram: string | null = null;

  constructor(d: OllamaDeps) {
    this.#d = d;
    this.#state = {
      status: 'checking',
      source: null,
      version: null,
      url: `http://${d.host}`,
      offer: null,
      progress: null,
      canStart: false,
      canStop: false,
      message: 'Looking for Ollama…',
      checkedAt: null,
    };
  }

  get state(): OllamaState {
    return this.#state;
  }

  /** The app started an Ollama process that is still running (it must be stopped before the app exits). */
  get ownsProcess(): boolean {
    return this.#running !== null;
  }

  get url(): string {
    return `http://${this.#d.host}`;
  }

  #set(patch: Partial<OllamaState>): OllamaState {
    this.#state = { ...this.#state, ...patch };
    this.#d.onChange(this.#state);
    return this.#state;
  }

  /** Asks the address for Ollama's version: Ollama, something else, or nobody. */
  async probe(): Promise<Probe> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), PROBE_TIMEOUT_MS);
    try {
      const res = await this.#d.fetch(`${this.url}/api/version`, { signal: ac.signal });
      if (!res.ok) return { kind: 'other' };
      const body = (await res.json().catch(() => null)) as { version?: unknown } | null;
      return typeof body?.version === 'string' && parseOllamaVersion(body.version) ? { kind: 'ollama', version: body.version } : { kind: 'other' };
    } catch {
      return { kind: 'none' };
    } finally {
      clearTimeout(timer);
    }
  }

  #versionDir(version: string): string {
    return path.join(this.#d.appDir, version);
  }

  /** The app's own unpacked copies, by version (never a `.unpacking` folder). */
  #appCopies(build: OllamaBuild | null): string[] {
    if (!build || !existsSync(this.#d.appDir)) return [];
    return readdirSync(this.#d.appDir)
      .filter((n) => parseOllamaVersion(n) && !n.includes('.unpacking') && existsSync(path.join(this.#d.appDir, n, build.binary)))
      .sort(compareOllamaVersions);
  }

  async #build(): Promise<{ release: OllamaRelease; build: OllamaBuild | null }> {
    const release = await this.#d.release();
    return { release, build: buildFor(release, this.#d.platform, this.#d.arch, await this.#d.amdGpu().catch(() => false)) };
  }

  async #offer(release: OllamaRelease, build: OllamaBuild): Promise<OllamaOffer> {
    const free = await this.#d.freeBytes(this.#d.appDir).catch(() => null);
    const dl = downloadBytes(build);
    return {
      version: release.version,
      downloadBytes: dl,
      installedBytes: build.installedBytes,
      licence: release.licence,
      source: release.page,
      folder: this.#versionDir(release.version),
      files: build.assets.map((a) => a.name),
      freeBytes: free,
      enoughSpace: free === null || free >= dl + build.installedBytes + DISK_HEADROOM,
    };
  }

  /** Looks again: what is running, installed or missing. Never changes anything. */
  recheck(): Promise<OllamaState> {
    if (this.#busy) return this.#busy;
    return this.#look();
  }

  async #look(): Promise<OllamaState> {
    const now = this.#d.now();
    const { release, build } = await this.#build();
    const p = await this.probe();
    const mine = this.#running;
    if (p.kind === 'ollama') {
      const source = mine?.source ?? 'user';
      const canStop = mine !== null;
      if (compareOllamaVersions(p.version, MIN_OLLAMA_VERSION) >= 0) {
        return this.#set({
          status: 'running',
          source,
          version: p.version,
          offer: null,
          progress: null,
          canStart: false,
          canStop,
          checkedAt: now,
          message: canStop
            ? `Ollama ${p.version} is running (started by the app; it stops when the app quits).`
            : `Ollama ${p.version} is running on this computer. The app uses it as it is.`,
        });
      }
      const appOld = mine?.source === 'app';
      return this.#set({
        status: 'too-old',
        source,
        version: p.version,
        offer: appOld && build ? await this.#offer(release, build) : null,
        progress: null,
        canStart: false,
        canStop,
        checkedAt: now,
        message: appOld
          ? `The app's Ollama ${p.version} is older than ${MIN_OLLAMA_VERSION}. Update it to ${release.version}.`
          : `Ollama ${p.version} is running, but the app needs ${MIN_OLLAMA_VERSION} or newer. Update Ollama (from its own app or ollama.com), then check again.`,
      });
    }
    if (p.kind === 'other') {
      return this.#set({
        status: 'error',
        source: null,
        version: null,
        offer: null,
        progress: null,
        canStart: false,
        canStop: false,
        checkedAt: now,
        message: `Another program is answering on ${this.#d.host}, where Ollama should be. Close it, then check again.`,
      });
    }
    // Nothing answers. The app's own copy first, then the user's program, then the offer.
    const copies = this.#appCopies(build);
    const current = copies.filter((v) => compareOllamaVersions(v, MIN_OLLAMA_VERSION) >= 0).pop();
    if (current) {
      return this.#set({
        status: 'stopped',
        source: 'app',
        version: current,
        offer: null,
        progress: null,
        canStart: true,
        canStop: false,
        checkedAt: now,
        message: `The app's Ollama ${current} is installed but not running. The app starts it when it's needed.`,
      });
    }
    if (copies.length && build) {
      const old = copies[copies.length - 1]!;
      return this.#set({
        status: 'too-old',
        source: 'app',
        version: old,
        offer: await this.#offer(release, build),
        progress: null,
        canStart: false,
        canStop: false,
        checkedAt: now,
        message: `The app's Ollama ${old} is older than ${MIN_OLLAMA_VERSION}. Update it to ${release.version}.`,
      });
    }
    const program = await this.#d.findUserProgram().catch(() => null);
    this.#userProgram = program;
    if (program) {
      const v = await this.#d.programVersion(program).catch(() => null);
      if (v && compareOllamaVersions(v, MIN_OLLAMA_VERSION) < 0) {
        return this.#set({
          status: 'too-old',
          source: 'user',
          version: v,
          offer: null,
          progress: null,
          canStart: false,
          canStop: false,
          checkedAt: now,
          message: `Ollama ${v} is installed, but the app needs ${MIN_OLLAMA_VERSION} or newer. Update Ollama (from its own app or ollama.com), then check again.`,
        });
      }
      return this.#set({
        status: 'stopped',
        source: 'user',
        version: v,
        offer: null,
        progress: null,
        canStart: true,
        canStop: false,
        checkedAt: now,
        message: `Ollama${v ? ` ${v}` : ''} is installed but not running. The app can start it (and stops it again when it quits).`,
      });
    }
    if (!build) {
      return this.#set({
        status: 'unsupported',
        source: null,
        version: null,
        offer: null,
        progress: null,
        canStart: false,
        canStop: false,
        checkedAt: now,
        message: "Ollama has no ready-made build for this computer's system and processor. Install it yourself from ollama.com, then check again.",
      });
    }
    const offer = await this.#offer(release, build);
    return this.#set({
      status: 'missing',
      source: null,
      version: null,
      offer,
      progress: null,
      canStart: false,
      canStop: false,
      checkedAt: now,
      message: offer.enoughSpace
        ? `Ollama isn't on this computer. The app can fetch Ollama ${offer.version} (${gb(offer.downloadBytes)} download, ${offer.licence} licence).`
        : `Ollama isn't on this computer, and there isn't enough free space to fetch it (it needs about ${gb(offer.downloadBytes + offer.installedBytes)}). Free some space, then check again.`,
    });
  }

  #serveSpec(release: OllamaRelease, build: OllamaBuild, version: string): ServeSpec {
    const bin = path.join(this.#versionDir(version), build.binary);
    return release.runWithNode ? { file: this.#d.nodePath, args: [bin], env: { ELECTRON_RUN_AS_NODE: '1' } } : { file: bin, args: [], env: {} };
  }

  async #startSpec(spec: ServeSpec, source: 'app' | 'user', version: string | null): Promise<OllamaState> {
    this.#set({ status: 'starting', source, version, canStart: false, message: 'Starting Ollama…' });
    const res = await this.#d.start(spec, this.#d.host, async () => {
      const p = await this.probe();
      return p.kind === 'ollama' ? p.version : null;
    });
    if (!res.ok) {
      this.#d.log?.(`[ollama] start failed: ${res.why}`);
      return this.#set({ status: 'error', canStart: true, canStop: false, message: res.why });
    }
    this.#running = { handle: res.handle, source };
    void res.handle.exited.then(() => {
      if (this.#running?.handle === res.handle) {
        this.#running = null;
        void this.recheck();
      }
    });
    return this.#look();
  }

  /** Starts the Ollama found here (the app's copy or the user's program). */
  start(): Promise<OllamaState> {
    if (this.#busy) return this.#busy;
    return this.#exclusive(async () => {
      const s = await this.#look();
      if (s.status !== 'stopped') return s;
      if (s.source === 'app') {
        const { release, build } = await this.#build();
        if (!build || !s.version) return s;
        return this.#startSpec(this.#serveSpec(release, build, s.version), 'app', s.version);
      }
      if (!this.#userProgram) return s;
      return this.#startSpec({ file: this.#userProgram, args: [], env: {} }, 'user', s.version);
    });
  }

  /** Starts Ollama when it isn't running yet (for the steps that need a model); the fresh state either way. */
  async ensureRunning(): Promise<OllamaState> {
    const s = await this.recheck();
    return s.status === 'stopped' ? this.start() : s;
  }

  /** Stops the Ollama the app started; never one the user started. */
  async stop(): Promise<OllamaState> {
    const r = this.#running;
    if (!r) return this.recheck();
    this.#running = null;
    await r.handle.stop();
    return this.recheck();
  }

  /** On quit: stop what the app started, quietly. */
  async shutdown(): Promise<void> {
    this.#abort?.abort();
    const r = this.#running;
    this.#running = null;
    if (r) await r.handle.stop().catch(() => undefined);
  }

  cancel(): OllamaState {
    this.#abort?.abort();
    return this.#state;
  }

  #exclusive(fn: () => Promise<OllamaState>): Promise<OllamaState> {
    const p = fn().finally(() => {
      this.#busy = null;
    });
    this.#busy = p;
    return p;
  }

  /**
   * Fetches the pinned Ollama: only after the user said yes to the offer, and only when there is one. Downloads every
   * archive (resuming), checks each against the pinned SHA-256 and the release's checksum list, unpacks into a
   * temporary folder, checks the signature (Windows), moves it into place, removes the app's older copies, and starts it.
   */
  fetch(): Promise<OllamaState> {
    if (this.#busy) return this.#busy;
    return this.#exclusive(async () => {
      const s = await this.#look();
      if (!s.offer || (s.status !== 'missing' && s.status !== 'too-old')) return s;
      if (!s.offer.enoughSpace) return s;
      const { release, build } = await this.#build();
      if (!build) return s;
      const ac = new AbortController();
      this.#abort = ac;
      const downloads = path.join(this.#d.appDir, 'downloads');
      const unpacking = `${this.#versionDir(release.version)}.unpacking`;
      try {
        const total = downloadBytes(build);
        this.#set({ status: 'downloading', progress: { received: 0, total }, canStart: false, message: `Downloading Ollama ${release.version}…` });
        const sums = parseSums(await fetchText(`${release.downloadBase}/${release.sumsName}`, { allowed: this.#d.allowed, fetch: this.#d.fetch, signal: ac.signal }));
        let done = 0;
        const archives: { file: string; format: ArchiveFormat }[] = [];
        for (const a of build.assets) {
          if (sums.get(a.name) !== a.sha256) {
            throw new DownloadError(`Ollama's own checksum list doesn't agree with the checksum the app expects for ${a.name}, so nothing was downloaded or installed.`);
          }
          let last = 0;
          const file = await fetchFile({
            url: `${release.downloadBase}/${a.name}`,
            target: path.join(downloads, a.name),
            bytes: a.bytes,
            sha256: a.sha256,
            allowed: this.#d.allowed,
            fetch: this.#d.fetch,
            signal: ac.signal,
            onProgress: (received) => {
              // At most a few updates a second reach the window.
              const t = this.#d.now();
              if (t - last < 200 && received < a.bytes) return;
              last = t;
              this.#set({ status: 'downloading', progress: { received: done + received, total }, message: `Downloading Ollama ${release.version}…` });
            },
          });
          done += a.bytes;
          archives.push({ file, format: a.format });
        }
        this.#set({ status: 'unpacking', progress: null, message: `Unpacking Ollama ${release.version}…` });
        rmSync(unpacking, { recursive: true, force: true });
        mkdirSync(unpacking, { recursive: true });
        for (const a of archives) await this.#d.unpack(a.file, a.format, unpacking);
        const bin = path.join(unpacking, build.binary);
        if (!existsSync(bin)) throw new Error(`The archive didn't contain Ollama's program (${build.binary}), so nothing was installed.`);
        if (this.#d.checkSignature) {
          this.#set({ status: 'verifying', message: "Checking Ollama's signature…" });
          const sig = await this.#d.checkSignature(bin);
          if (!sig.ok) throw new Error(sig.why ?? "Ollama's signature couldn't be checked, so it wasn't installed.");
        }
        const final = this.#versionDir(release.version);
        rmSync(final, { recursive: true, force: true });
        renameSync(unpacking, final);
        rmSync(downloads, { recursive: true, force: true });
        for (const old of this.#appCopies(build)) if (old !== release.version) rmSync(this.#versionDir(old), { recursive: true, force: true });
        this.#d.log?.(`[ollama] installed ${release.version} in ${final}`);
        // An older copy of the app's own may still be running: replace it.
        if (this.#running?.source === 'app') {
          const r = this.#running;
          this.#running = null;
          await r.handle.stop();
        }
        if ((await this.probe()).kind !== 'none') return this.#look();
        return this.#startSpec(this.#serveSpec(release, build, release.version), 'app', release.version);
      } catch (err) {
        rmSync(unpacking, { recursive: true, force: true });
        const cancelled = err instanceof DownloadError && err.cancelled;
        const message = err instanceof Error ? err.message : String(err);
        this.#d.log?.(`[ollama] fetch ${cancelled ? 'cancelled' : 'failed'}: ${message}`);
        const after = await this.#look();
        return this.#set({ status: cancelled ? after.status : 'error', progress: null, message, offer: after.offer });
      } finally {
        this.#abort = null;
      }
    });
  }
}

// ---- real dependencies -------------------------------------------------------------------------

/** Where the user's own Ollama program usually is, plus PATH. Never a `.cmd`, never through a shell. */
export async function findUserOllama(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, exists: (file: string) => boolean = existsSync): Promise<string | null> {
  const candidates: string[] = [];
  if (platform === 'win32') {
    const local = env['LOCALAPPDATA'];
    if (local) candidates.push(path.win32.join(local, 'Programs', 'Ollama', 'ollama.exe'));
  } else if (platform === 'darwin') {
    candidates.push('/Applications/Ollama.app/Contents/Resources/ollama', '/opt/homebrew/bin/ollama', '/usr/local/bin/ollama');
  } else {
    candidates.push('/usr/local/bin/ollama', '/usr/bin/ollama');
  }
  for (const c of candidates) if (exists(c)) return c;
  const P = platform === 'win32' ? path.win32 : path.posix;
  const name = platform === 'win32' ? 'ollama.exe' : 'ollama';
  for (const dir of (env['PATH'] ?? env['Path'] ?? '').split(platform === 'win32' ? ';' : ':')) {
    if (!dir.trim()) continue;
    const f = P.join(dir.trim(), name);
    if (exists(f)) return f;
  }
  return null;
}

/** `ollama --version` → "0.40.19" (it prints "ollama version is 0.40.19", plus a warning when no server runs). */
export function parseVersionOutput(out: string): string | null {
  const m = /version is\s+v?(\d+\.\d+\.\d+[\w.+-]*)/i.exec(out) ?? /\bv?(\d+\.\d+\.\d+)\b/.exec(out);
  return m?.[1] ?? null;
}

export function programVersion(file: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(file, ['--version'], { timeout: 10_000, windowsHide: true, env: { ...process.env, OLLAMA_HOST: '127.0.0.1:0' } }, (_err, stdout, stderr) =>
      resolve(parseVersionOutput(`${String(stdout)}\n${String(stderr)}`)),
    );
  });
}

export async function freeBytesAt(dir: string): Promise<number | null> {
  let d = dir;
  for (let i = 0; i < 20; i++) {
    try {
      const s = await statfs(d);
      return Number(s.bavail) * Number(s.bsize);
    } catch {
      const up = path.dirname(d);
      if (up === d) return null;
      d = up;
    }
  }
  return null;
}

/** e2e only: the fake release server's `release.json` (same shape as the pinned table, with runWithNode). */
export async function e2eRelease(base: string, fetchFn: typeof fetch = fetch): Promise<OllamaRelease> {
  const res = await fetchFn(`${base}/release.json`);
  if (!res.ok) throw new Error(`The e2e release server answered HTTP ${res.status}.`);
  return (await res.json()) as OllamaRelease;
}

export interface RealDepsOptions {
  appDir: string;
  host: string;
  amdGpu: () => Promise<boolean>;
  onChange: (s: OllamaState) => void;
  /** e2e: the fake release server's base URL. */
  e2eReleaseBase?: string | undefined;
  log?: (line: string) => void;
}

export function realOllamaDeps(o: RealDepsOptions): OllamaDeps {
  const e2e = o.e2eReleaseBase;
  const loopbackOnly = (url: URL): boolean => url.protocol === 'http:' && url.hostname === '127.0.0.1';
  return {
    platform: process.platform,
    arch: process.arch,
    env: process.env,
    appDir: o.appDir,
    host: o.host,
    release: e2e ? () => e2eRelease(e2e) : async () => PINNED_OLLAMA,
    allowed: e2e ? loopbackOnly : githubOnly,
    fetch: (input, init) => fetch(input, init),
    amdGpu: o.amdGpu,
    freeBytes: freeBytesAt,
    // Under e2e the user's real Ollama is never looked for or started.
    findUserProgram: e2e ? async () => null : () => findUserOllama(process.platform, process.env),
    programVersion,
    start: (spec, host, probe) => startServer(spec, host, { probe }),
    unpack: (archive, format, dest) => unpackArchive(archive, format, dest),
    checkSignature: process.platform === 'win32' && !e2e ? (file) => checkSignature(file) : null,
    nodePath: process.execPath,
    onChange: o.onChange,
    now: () => Date.now(),
    ...(o.log ? { log: o.log } : {}),
  };
}
