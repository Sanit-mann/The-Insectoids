import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import type { ProjectCopyPreview } from '@insectoids/shared';
import { type Git, LEFT_OUT_FOLDERS, initProject, realGit } from './project-init';
import { BRAIN_FOLDER, HIVE_FOLDER, hiveDirFor, inWorkplace, sameDir } from './workplace-paths';

export { BRAIN_FOLDER, HIVE_FOLDER, hiveDirFor, inWorkplace };

const same = sameDir;

/**
 * The Workplace (Onboarding 08-D10): one folder holds the Brain, every project, and the hive's files for them.
 *
 *   Workplace\Brain\        the Brain
 *   Workplace\<project>\    a project's own files (a git repository)
 *   Workplace\.hive\<p>\    the hive's files for that project (insects' working copies)
 *
 * New projects are made inside it by name. A folder from outside is copied in (the original is never touched): a git
 * repository with `git clone` (history and branches come along), a plain folder file by file, without dependency and
 * build folders, which can be rebuilt.
 */

/** Names the Workplace itself uses: never a project's. */
const RESERVED = new Set([BRAIN_FOLDER.toLowerCase(), HIVE_FOLDER]);
/** Windows' forbidden characters and device names (the strictest of the three systems). */
// eslint-disable-next-line no-control-regex -- control characters are exactly what folder names may not hold
const BAD_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;
const DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/** Why a folder can't be a project in the Workplace (the Workplace itself, its Brain or its hive folder), or null. */
export function workplaceRefusal(p: string, workplace: string): string | null {
  if (same(p, workplace)) return 'That is the Workplace itself. Make a new project, or pick a project folder inside it.';
  if (inWorkplace(p, path.join(workplace, BRAIN_FOLDER))) return 'That is the Brain folder, not a project.';
  if (inWorkplace(p, path.join(workplace, HIVE_FOLDER))) return "That is the hive's own folder, not a project.";
  return null;
}

/** A project name as the user typed it: null when it's fine, else why not (in words). */
export function checkProjectName(name: string, workplace: string): string | null {
  const n = name.trim();
  if (!n) return 'Give the project a name.';
  if (n.length > 80) return 'Keep the name under 80 characters.';
  if (BAD_CHARS.test(n)) return 'A project name can\'t contain < > : " / \\ | ? or *.';
  if (DEVICE.test(n) || /[. ]$/.test(n) || n.startsWith('.')) return "That name isn't allowed for a folder. Try another.";
  if (RESERVED.has(n.toLowerCase())) return `"${n}" is used by the Workplace itself. Try another name.`;
  if (existsSync(path.join(workplace, n))) return `There is already a "${n}" in the Workplace. Pick another name, or open that folder.`;
  return null;
}

/** "my-app", "my-app 2", "my-app 3", … : the first name not taken in the Workplace. */
export function freeName(base: string, workplace: string): string {
  const clean = base.replace(BAD_CHARS, '-').replace(/[. ]+$/, '').replace(/^\.+/, '') || 'Project';
  const ok = (n: string): boolean => !RESERVED.has(n.toLowerCase()) && !existsSync(path.join(workplace, n));
  if (ok(clean)) return clean;
  for (let i = 2; i < 1000; i++) if (ok(`${clean} ${i}`)) return `${clean} ${i}`;
  throw new Error('Too many projects share that name.');
}

/** The project folders in the Workplace (not the Brain, the hive's folder or hidden folders), by name. */
export function listProjects(workplace: string): { name: string; path: string }[] {
  if (!existsSync(workplace)) return [];
  return readdirSync(workplace, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !RESERVED.has(e.name.toLowerCase()))
    .map((e) => ({ name: e.name, path: path.join(workplace, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Makes the Workplace folder (and nothing else in it yet). */
export function ensureWorkplace(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

/** A new, empty project in the Workplace: its folder, a git repository on `main` with an empty first commit. */
export async function createProject(name: string, workplace: string, git: Git = realGit): Promise<string> {
  const bad = checkProjectName(name, workplace);
  if (bad) throw new Error(bad);
  const dir = path.join(workplace, name.trim());
  mkdirSync(dir, { recursive: true });
  try {
    await initProject(dir, { state: 'not-git', secretPaths: [] }, git);
  } catch (err) {
    rmSync(dir, { recursive: true, force: true }); // nothing half-made is left behind
    throw err;
  }
  return dir;
}

export const MAX_COPY_FILES = 20_000;
export const MAX_COPY_BYTES = 2 * 1024 ** 3;

const leftOut = (name: string): boolean => (LEFT_OUT_FOLDERS as readonly string[]).includes(name);

/** What copying `source` into the Workplace would do, before anything happens. */
export async function previewCopy(source: string, workplace: string, o: { git?: Git; maxFiles?: number; maxBytes?: number } = {}): Promise<ProjectCopyPreview> {
  const git = o.git ?? realGit;
  const maxFiles = o.maxFiles ?? MAX_COPY_FILES;
  const maxBytes = o.maxBytes ?? MAX_COPY_BYTES;
  const name = freeName(path.basename(path.resolve(source)), workplace);
  const base: ProjectCopyPreview = {
    source,
    target: path.join(workplace, name),
    name,
    files: 0,
    bytes: 0,
    leftOut: [],
    git: null,
    refused: null,
  };
  if (inWorkplace(workplace, source)) return { ...base, refused: `The Workplace is inside ${source}. Pick the folder of one project.` };
  // A git repository: what a clone brings, and what it doesn't (uncommitted changes).
  let top: string | null;
  try {
    top = (await git(['rev-parse', '--show-toplevel'], source)).trim();
  } catch {
    top = null;
  }
  if (top && same(top, source)) {
    try {
      await git(['rev-parse', '--verify', '--quiet', 'HEAD'], source);
      const branch = (await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], source).catch(() => '')).trim() || null;
      const changes = (await git(['status', '--porcelain', '--untracked-files=normal'], source)).split('\n').filter(Boolean).length;
      const files = (await git(['ls-files', '-z'], source)).split('\0').filter(Boolean);
      let bytes = 0;
      for (const f of files) {
        try {
          bytes += lstatSync(path.join(source, f)).size;
        } catch {
          // deleted in the working folder: the clone brings the committed one
        }
      }
      const preview = { ...base, files: files.length, bytes, git: { branch, uncommitted: changes } };
      if (files.length > maxFiles) return { ...preview, refused: `${source} holds more than ${maxFiles.toLocaleString('en-US')} files. Pick the folder of one project.` };
      return preview;
    } catch {
      // A repository without a first commit: copied as a plain folder (its .git isn't), then offered a first commit.
    }
  } else if (top) {
    return { ...base, refused: `${source} is inside the git repository ${top}. Pick the repository's own folder.` };
  }
  // A plain folder: walked as the copy will be.
  const folders = new Map<string, number>();
  let tooMany = false;
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (tooMany) return;
      if (e.isDirectory()) {
        if (e.name === '.git') continue;
        if (leftOut(e.name)) {
          folders.set(e.name, (folders.get(e.name) ?? 0) + 1);
          continue;
        }
        walk(path.join(dir, e.name));
      } else if (!e.isSymbolicLink()) {
        base.files++;
        try {
          base.bytes += lstatSync(path.join(dir, e.name)).size;
        } catch {
          // unreadable: copied if it can be
        }
        if (base.files > maxFiles) tooMany = true;
      }
    }
  };
  walk(source);
  base.leftOut = [...folders.keys()];
  if (tooMany) return { ...base, refused: `${source} holds more than ${maxFiles.toLocaleString('en-US')} files. Pick the folder of one project.` };
  if (base.bytes > maxBytes) return { ...base, refused: `${source} holds more than ${(maxBytes / 1024 ** 3).toFixed(1)} GB. Pick the folder of one project.` };
  return base;
}

/**
 * Copies `source` into the Workplace as the preview said (the user said yes). Returns the copy's folder. A git
 * repository is cloned; a plain folder is copied file by file, without dependency and build folders and without a
 * `.git` (it gets the "make it a git repository" offer next). On failure nothing is left behind.
 */
export async function copyProject(preview: ProjectCopyPreview, git: Git = realGit): Promise<string> {
  if (preview.refused) throw new Error(preview.refused);
  if (!existsSync(preview.source) || !statSync(preview.source).isDirectory()) throw new Error(`${preview.source} is no longer there.`);
  if (existsSync(preview.target)) throw new Error(`There is already a "${preview.name}" in the Workplace. Pick the folder again.`);
  try {
    if (preview.git) {
      await git(['clone', '--no-hardlinks', '--quiet', preview.source, preview.target], path.dirname(preview.target));
    } else {
      cpSync(preview.source, preview.target, {
        recursive: true,
        filter: (src) => {
          const name = path.basename(src);
          if (same(src, preview.source)) return true;
          return name !== '.git' && !(leftOut(name) && statSync(src).isDirectory());
        },
      });
    }
  } catch (err) {
    rmSync(preview.target, { recursive: true, force: true });
    throw err;
  }
  return preview.target;
}
