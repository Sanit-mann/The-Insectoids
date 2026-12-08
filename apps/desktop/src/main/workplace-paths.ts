import { realpathSync } from 'node:fs';
import path from 'node:path';

/**
 * Where things live in the Workplace (Onboarding 08-D10), shared by main and the Brain host:
 * Workplace\Brain (the Brain), Workplace\<project> (a project), Workplace\.hive\<project> (the hive's files for it).
 */

export const BRAIN_FOLDER = 'Brain';
export const HIVE_FOLDER = '.hive';

/** A folder's real path when it exists (links followed, as git reports them: macOS's /var is /private/var), else as given. */
const real = (p: string): string => {
  try {
    return realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};

/** Same folder? (links followed; case ignored on Windows and macOS, as their disks do.) */
export const sameDir = (a: string, b: string): boolean => {
  const n = (p: string): string => (process.platform === 'win32' || process.platform === 'darwin' ? real(p).toLowerCase() : real(p));
  return n(a) === n(b);
};

/** Is `p` the Workplace or inside it? */
export function inWorkplace(p: string, workplace: string): boolean {
  const rel = path.relative(path.resolve(workplace), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Where a project's hive files go: `Workplace\.hive\<project folder name>` for a project directly in the Workplace,
 * else null (projects from before the Workplace keep theirs where they were).
 */
export function hiveDirFor(projectRoot: string, workplace: string | null): string | null {
  if (!workplace) return null;
  const parent = path.dirname(path.resolve(projectRoot));
  return sameDir(parent, workplace) ? path.join(workplace, HIVE_FOLDER, path.basename(projectRoot)) : null;
}
