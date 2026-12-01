import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Resumable, checked downloads for Ollama's release files (Phase 5 A3). Like the meaning-search model download:
 * a `.part` file that resumes with a Range request, a stall timeout, progress, and a SHA-256 check before the file
 * counts. Only https from GitHub's release hosts (tests pass their own rule for a loopback server).
 */

export const GITHUB_RELEASE_HOSTS: readonly RegExp[] = [/^github\.com$/, /^release-assets\.githubusercontent\.com$/, /^objects\.githubusercontent\.com$/];

export class DownloadError extends Error {
  constructor(
    message: string,
    /** The download was cancelled by the user (not a failure to report as one). */
    readonly cancelled = false,
  ) {
    super(message);
    this.name = 'DownloadError';
  }
}

export interface FetchFileOptions {
  url: string;
  /** Where the finished file goes; `${target}.part` holds it while it downloads. */
  target: string;
  bytes: number;
  sha256: string;
  allowed: (url: URL) => boolean;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (received: number) => void;
  /** No progress for this long stops the download (default 60 s); it resumes next time. */
  stallTimeoutMs?: number;
}

/** The allowed-host rule for GitHub releases: https only, GitHub's hosts only. */
export function githubOnly(url: URL): boolean {
  return url.protocol === 'https:' && GITHUB_RELEASE_HOSTS.some((re) => re.test(url.hostname));
}

export async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    createReadStream(path)
      .on('data', (c) => h.update(c))
      .on('end', () => resolve())
      .on('error', reject);
  });
  return h.digest('hex');
}

async function fetchFollowing(url: URL, o: FetchFileOptions, signal: AbortSignal, from: number): Promise<Response> {
  const fetchFn = o.fetch ?? fetch;
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    if (!o.allowed(current)) throw new DownloadError(`Refused to download from ${current.host}: only Ollama's GitHub releases are allowed.`);
    const res = await fetchFn(current, { redirect: 'manual', signal, headers: from > 0 ? { range: `bytes=${from}-` } : {} });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new DownloadError('The download server sent a redirect without a location.');
      current = new URL(loc, current);
      continue;
    }
    return res;
  }
  throw new DownloadError('The download server redirected too many times.');
}

/** A small text file (the checksum list), from the same hosts. */
export async function fetchText(url: string, o: Pick<FetchFileOptions, 'allowed' | 'fetch' | 'signal'>, maxBytes = 64 * 1024): Promise<string> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30_000);
  const onAbort = (): void => ac.abort();
  o.signal?.addEventListener('abort', onAbort);
  try {
    const res = await fetchFollowing(new URL(url), { ...o, url, target: '', bytes: 0, sha256: '' }, ac.signal, 0);
    if (res.status !== 200) throw new DownloadError(`The checksum list couldn't be read (HTTP ${res.status}).`);
    const text = await res.text();
    if (text.length > maxBytes) throw new DownloadError('The checksum list is larger than expected.');
    return text;
  } catch (err) {
    if (o.signal?.aborted) throw new DownloadError('The download was cancelled.', true);
    throw err;
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Downloads one file, resuming a `.part` left by an earlier try. A finished file that already matches its SHA-256
 * is kept as it is. A file that fails its check is deleted, so the next try starts clean.
 */
export async function fetchFile(o: FetchFileOptions): Promise<string> {
  if (existsSync(o.target) && statSync(o.target).size === o.bytes && (await sha256File(o.target)) === o.sha256) return o.target;
  mkdirSync(dirname(o.target), { recursive: true });
  const part = `${o.target}.part`;
  let from = existsSync(part) ? statSync(part).size : 0;
  if (from > o.bytes) {
    rmSync(part, { force: true });
    from = 0;
  }
  if (from < o.bytes) {
    const stall = o.stallTimeoutMs ?? 60_000;
    const ac = new AbortController();
    let stalled = false;
    let timer = setTimeout(() => {
      stalled = true;
      ac.abort();
    }, stall);
    const onAbort = (): void => ac.abort();
    o.signal?.addEventListener('abort', onAbort);
    try {
      const res = await fetchFollowing(new URL(o.url), o, ac.signal, from);
      if (res.status === 200 && from > 0) from = 0; // the server ignored the range: start over
      else if (res.status === 416 && from > 0) from = -1; // nothing left to send: check what's there
      else if (res.status !== 200 && res.status !== 206) throw new DownloadError(`The download server answered HTTP ${res.status}.`);
      if (from >= 0) {
        if (!res.body) throw new DownloadError('The download server sent nothing.');
        const fh = await open(part, from > 0 ? 'a' : 'w');
        let received = from;
        o.onProgress?.(received);
        try {
          for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
            clearTimeout(timer);
            timer = setTimeout(() => {
              stalled = true;
              ac.abort();
            }, stall);
            received += chunk.byteLength;
            if (received > o.bytes) throw new DownloadError('The file is larger than expected, so it was refused.');
            await fh.write(chunk);
            o.onProgress?.(received);
          }
        } finally {
          await fh.close();
        }
      }
    } catch (err) {
      if (o.signal?.aborted) throw new DownloadError('The download was cancelled. It continues where it stopped next time.', true);
      if (stalled) throw new DownloadError(`The download stopped making progress for ${Math.round(stall / 1000)} seconds. Try again: it continues where it stopped.`);
      if (err instanceof DownloadError) {
        if (/larger than expected/.test(err.message)) rmSync(part, { force: true });
        throw err;
      }
      throw new DownloadError(`The download was interrupted (${err instanceof Error ? err.message : String(err)}). Try again: it continues where it stopped.`);
    } finally {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
    }
  }
  const size = existsSync(part) ? statSync(part).size : 0;
  if (size < o.bytes) throw new DownloadError('The download ended early. Try again: it continues where it stopped.');
  if ((await sha256File(part)) !== o.sha256) {
    rmSync(part, { force: true });
    throw new DownloadError("The downloaded file doesn't match its checksum, so it was deleted and nothing was installed.");
  }
  rmSync(o.target, { force: true });
  renameSync(part, o.target);
  return o.target;
}
