import { execFile } from 'node:child_process';
import { type Dirent, appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { detectSecrets } from '@insectoids/brain';
import type { ProjectInitPreview } from '@insectoids/shared';

/**
 * Any folder as a project (the hive works on git projects so every change can be reviewed and undone).
 *
 * When the folder the user picked isn't a git repository yet (or is one without a first commit), main looks at it
 * and offers to make it one, saying first what that does: how many files the first commit holds, and what is left
 * out of it. Only on the user's yes does it run `git init` and commit. Nothing in the user's files changes: what is
 * left out goes into `.git/info/exclude` (git's own, uncommitted ignore list), not into a new `.gitignore`.
 *
 * Left out: dependency and build folders (`node_modules`, `dist`, …) and secret-looking files, by name (`.env`,
 * keys, certificates) and by content (the app's secret guard, on small text files). Refused outright: the home
 * folder, a drive or file-system root, and folders too big to be one project.
 */

const execFileP = promisify(execFile);
export type Git = (args: readonly string[], cwd: string) => Promise<string>;
export const realGit: Git = async (args, cwd) => (await execFileP('git', [...args], { cwd, windowsHide: true, maxBuffer: 8 * 1024 * 1024 })).stdout;

/** The hive's own identity (as the workspace's commits use), for the first commit when git has none set. */
export const HIVE_NAME = 'The Insectoids';
export const HIVE_EMAIL = 'hive@insectoids.local';

export const MAX_FILES = 20_000;
export const MAX_BYTES = 2 * 1024 ** 3;
/** Files up to this size are read for secrets (the app's guard); at most CONTENT_SCAN_FILES of them. */
const CONTENT_SCAN_BYTES = 64 * 1024;
const CONTENT_SCAN_FILES = 3_000;

/** Folders that hold dependencies or build output: never part of a first commit. */
export const LEFT_OUT_FOLDERS = ['node_modules', 'dist', 'build', 'out', '.next', '.nuxt', '.svelte-kit', 'target', '__pycache__', '.venv', 'venv', '.cache', 'coverage', '.turbo', '.parcel-cache', '.gradle'] as const;
/** Operating-system clutter. */
const LEFT_OUT_FILES = ['.DS_Store', 'Thumbs.db', 'desktop.ini'] as const;
/** Secret-looking file names (git ignore patterns). Examples and public keys are kept. */
export const SECRET_PATTERNS = ['.env', '.env.*', '!.env.example', '!.env.sample', '!.env.template', '*.pem', '*.key', '*.p12', '*.pfx', '*.keystore', '*.jks', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', '.netrc', '.npmrc', '.pypirc', 'credentials.json', 'secrets.json', 'service-account*.json'] as const;

/** Does a file name look like a secret (the same rules as SECRET_PATTERNS)? */
export function secretName(name: string): boolean {
  const n = name.toLowerCase();
  if (['.env.example', '.env.sample', '.env.template'].includes(n)) return false;
  if (n === '.env' || n.startsWith('.env.')) return true;
  if (/\.(pem|key|p12|pfx|keystore|jks)$/.test(n)) return true;
  if (['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', '.netrc', '.npmrc', '.pypirc', 'credentials.json', 'secrets.json'].includes(n)) return true;
  return /^service-account.*\.json$/.test(n);
}

export type FolderState = { state: 'repo'; top: string } | { state: 'no-commits'; top: string } | { state: 'not-git' };

/** Is the folder (inside) a git repository, and does it have a first commit? */
export async function folderState(dir: string, git: Git = realGit): Promise<FolderState> {
  let top: string;
  try {
    top = (await git(['rev-parse', '--show-toplevel'], dir)).trim();
  } catch {
    return { state: 'not-git' };
  }
  try {
    await git(['rev-parse', '--verify', '--quiet', 'HEAD'], top);
    return { state: 'repo', top };
  } catch {
    return { state: 'no-commits', top };
  }
}

const gb = (n: number): string => `${(n / 1024 ** 3).toFixed(1)} GB`;

/** Why this folder can't become a project as a whole, or null. */
function refusal(dir: string, home: string, platform: NodeJS.Platform): string | null {
  const P = platform === 'win32' ? path.win32 : path.posix;
  const norm = (p: string): string => {
    const r = P.resolve(p);
    return platform === 'win32' || platform === 'darwin' ? r.toLowerCase() : r;
  };
  const d = norm(dir);
  if (d === norm(P.parse(d).root)) return `${dir} is the root of a drive. Pick the folder of one project inside it.`;
  if (d === norm(home)) return `${dir} is your home folder. Pick the folder of one project inside it.`;
  return null;
}

export interface PreviewOptions {
  home?: string;
  platform?: NodeJS.Platform;
  maxFiles?: number;
  maxBytes?: number;
}

/**
 * What making `dir` a git repository would commit and leave out, before anything happens. `state` is the folder's
 * state from folderState ('not-git' or 'no-commits'); `top` is where the repository is (or will be).
 */
export function previewInit(dir: string, state: 'not-git' | 'no-commits', o: PreviewOptions = {}): ProjectInitPreview & { secretPaths: string[] } {
  const platform = o.platform ?? process.platform;
  const maxFiles = o.maxFiles ?? MAX_FILES;
  const maxBytes = o.maxBytes ?? MAX_BYTES;
  const base = { path: dir, state, files: 0, bytes: 0, leftOut: { folders: [] as { name: string; files: number }[], secrets: [] as string[], secretCount: 0 }, refused: null as string | null };
  const refused = refusal(dir, o.home ?? homedir(), platform);
  if (refused) return { ...base, refused, secretPaths: [] };

  const folders = new Map<string, number>();
  const secretPaths: string[] = [];
  let scanned = 0;
  let tooMany = false;
  const countIn = (folder: string): number => {
    let n = 0;
    const stack = [folder];
    while (stack.length && n <= maxFiles) {
      const f = stack.pop()!;
      let entries: Dirent[];
      try {
        entries = readdirSync(f, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (e.isDirectory()) stack.push(path.join(f, e.name));
        else n++;
      }
    }
    return n;
  };
  const walk = (folder: string, rel: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (tooMany) return;
      const full = path.join(folder, e.name);
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue; // git stores the link itself; its target isn't walked
      if (e.isDirectory()) {
        if (e.name === '.git') continue;
        if ((LEFT_OUT_FOLDERS as readonly string[]).includes(e.name)) {
          folders.set(e.name, (folders.get(e.name) ?? 0) + countIn(full));
          continue;
        }
        walk(full, relPath);
        continue;
      }
      if ((LEFT_OUT_FILES as readonly string[]).includes(e.name)) continue;
      let size: number;
      try {
        size = lstatSync(full).size;
      } catch {
        continue;
      }
      let secret = secretName(e.name);
      if (!secret && size > 0 && size <= CONTENT_SCAN_BYTES && scanned < CONTENT_SCAN_FILES) {
        scanned++;
        try {
          const text = readFileSync(full, 'utf8');
          if (!text.includes('\u0000') && detectSecrets(text).length > 0) secret = true;
        } catch {
          // unreadable: counted like any other file
        }
      }
      if (secret) {
        secretPaths.push(relPath);
        continue;
      }
      base.files++;
      base.bytes += size;
      if (base.files > maxFiles) tooMany = true;
    }
  };
  walk(dir, '');
  if (tooMany) return { ...base, refused: `${dir} holds more than ${maxFiles.toLocaleString('en-US')} files. Pick the folder of one project.`, secretPaths: [] };
  if (base.bytes > maxBytes) return { ...base, refused: `${dir} holds more than ${gb(maxBytes)} of files to commit. Pick the folder of one project.`, secretPaths: [] };
  return {
    ...base,
    leftOut: {
      folders: [...folders.entries()].map(([name, files]) => ({ name, files })).sort((a, b) => b.files - a.files),
      secrets: secretPaths.slice(0, 10),
      secretCount: secretPaths.length,
    },
    secretPaths,
  };
}

/** The block added to `.git/info/exclude`: git's own ignore list for this repository, never committed. */
export function excludeBlock(secretPaths: readonly string[]): string {
  const escape = (p: string): string => `/${p.replace(/([*?[\\!#])/g, '\\$1')}`;
  return [
    '',
    '# Added by The Insectoids when this folder became a git repository: never committed.',
    ...LEFT_OUT_FOLDERS.map((f) => `${f}/`),
    ...LEFT_OUT_FILES,
    ...SECRET_PATTERNS,
    ...secretPaths.map(escape),
    '',
  ].join('\n');
}

/**
 * Makes `dir` a git repository with a first commit (the user said yes to the preview). `not-git`: `git init` on a
 * `main` branch first. Everything the preview left out goes into `.git/info/exclude`. The commit uses the user's
 * own git name and email when set, else the hive's (for this commit only). An empty folder gets an empty first commit.
 */
export async function initProject(dir: string, preview: { state: 'not-git' | 'no-commits'; secretPaths: readonly string[] }, git: Git = realGit): Promise<void> {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`The folder ${dir} does not exist.`);
  if (preview.state === 'not-git') {
    try {
      await git(['init', '-b', 'main'], dir);
    } catch {
      await git(['init'], dir); // git older than 2.28 has no -b
    }
  }
  const top = (await git(['rev-parse', '--show-toplevel'], dir)).trim();
  const gitDir = path.resolve(top, (await git(['rev-parse', '--git-dir'], top)).trim());
  mkdirSync(path.join(gitDir, 'info'), { recursive: true });
  appendFileSync(path.join(gitDir, 'info', 'exclude'), excludeBlock(preview.secretPaths));
  const has = async (key: string): Promise<boolean> => (await git(['config', '--get', key], top).catch(() => '')).trim().length > 0;
  const identity = (await has('user.name')) && (await has('user.email')) ? [] : ['-c', `user.name=${HIVE_NAME}`, '-c', `user.email=${HIVE_EMAIL}`];
  await git(['add', '-A'], top);
  await git([...identity, 'commit', '--allow-empty', '--no-verify', '-q', '-m', 'First commit (made by The Insectoids when you chose this folder)'], top);
}

/** The user's own git name for the preview, or null when the hive's identity would be used. */
export async function commitIdentity(dir: string, git: Git = realGit): Promise<string | null> {
  const get = async (key: string): Promise<string> => (await git(['config', '--get', key], dir).catch(() => '')).trim();
  const [name, email] = [await get('user.name'), await get('user.email')];
  return name && email ? `${name} <${email}>` : null;
}
