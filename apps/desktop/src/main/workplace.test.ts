import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Git } from './project-init';
import { checkProjectName, copyProject, createProject, freeName, hiveDirFor, listProjects, previewCopy, workplaceRefusal } from './workplace';

/** The Workplace (08-D10), with real folders and real git (this computer's own git settings kept out). */
let root: string;
let wp: string;
let globalConfig: string;
const env = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1' });
const git: Git = async (args, cwd) => execFileSync('git', [...args], { cwd, encoding: 'utf8', env: env() });
const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: env() }).trim();
const file = (p: string, text = 'x\n'): void => {
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, text);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'insectoids-wp-'));
  wp = join(root, 'Workplace');
  mkdirSync(wp);
  globalConfig = join(root, 'gitconfig');
  writeFileSync(globalConfig, '');
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

describe('names and places', () => {
  it('checks a new project’s name before anything is made', () => {
    expect(checkProjectName('Recipe site', wp)).toBeNull();
    expect(checkProjectName('   ', wp)).toBe('Give the project a name.');
    expect(checkProjectName('a/b', wp)).toMatch(/can't contain/);
    expect(checkProjectName('what?', wp)).toMatch(/can't contain/);
    expect(checkProjectName('CON', wp)).toMatch(/isn't allowed/);
    expect(checkProjectName('.secret', wp)).toMatch(/isn't allowed/);
    expect(checkProjectName('Brain', wp)).toMatch(/used by the Workplace itself/);
    mkdirSync(join(wp, 'Taken'));
    expect(checkProjectName('Taken', wp)).toMatch(/There is already a "Taken"/);
  });

  it('finds a free name for a copy, and never the Brain or the hive’s folder', () => {
    expect(freeName('my-app', wp)).toBe('my-app');
    mkdirSync(join(wp, 'my-app'));
    expect(freeName('my-app', wp)).toBe('my-app 2');
    expect(freeName('Brain', wp)).toBe('Brain 2');
    expect(freeName('what?', wp)).toBe('what-');
  });

  it('keeps the hive’s files in Workplace\\.hive\\<project> for projects directly in it, else where they were', () => {
    expect(hiveDirFor(join(wp, 'Recipe site'), wp)).toBe(join(wp, '.hive', 'Recipe site'));
    expect(hiveDirFor(join(wp, 'a', 'deeper'), wp)).toBeNull();
    expect(hiveDirFor(join(root, 'elsewhere'), wp)).toBeNull();
    expect(hiveDirFor(join(wp, 'Recipe site'), null)).toBeNull();
  });

  it('refuses the Workplace itself, its Brain and its hive folder as projects', () => {
    expect(workplaceRefusal(wp, wp)).toMatch(/the Workplace itself/);
    expect(workplaceRefusal(join(wp, 'Brain', 'x'), wp)).toMatch(/the Brain folder/);
    expect(workplaceRefusal(join(wp, '.hive', 'p'), wp)).toMatch(/hive's own folder/);
    expect(workplaceRefusal(join(wp, 'Recipe site'), wp)).toBeNull();
  });

  it('lists the projects, not the Brain, the hive’s folder or hidden ones', () => {
    for (const d of ['Brain', '.hive', '.git', 'Zeta', 'Alpha']) mkdirSync(join(wp, d));
    writeFileSync(join(wp, 'notes.txt'), '');
    expect(listProjects(wp).map((p) => p.name)).toEqual(['Alpha', 'Zeta']);
  });
});

describe('a new project', () => {
  it('is a folder in the Workplace, a git repository on main with an empty first commit', async () => {
    const dir = await createProject('Recipe site', wp, git);
    expect(dir).toBe(join(wp, 'Recipe site'));
    expect(sh(dir, 'branch', '--show-current')).toBe('main');
    expect(sh(dir, 'log', '--format=%s')).toBe('First commit (made by The Insectoids when you chose this folder)');
    expect(sh(dir, 'ls-files')).toBe('');
  });

  it('refuses a bad or taken name and makes nothing', async () => {
    await expect(createProject('a|b', wp, git)).rejects.toThrow(/can't contain/);
    mkdirSync(join(wp, 'Taken'));
    await expect(createProject('Taken', wp, git)).rejects.toThrow(/already a "Taken"/);
    expect(listProjects(wp).map((p) => p.name)).toEqual(['Taken']);
  });
});

describe('copying a folder in', () => {
  /** A git repository outside the Workplace, with two commits, a second branch, an uncommitted change and node_modules. */
  function repo(): string {
    const dir = join(root, 'outside', 'my-app');
    file(join(dir, 'index.js'), 'one\n');
    sh(dir, 'init', '-q', '-b', 'main');
    sh(dir, '-c', 'user.name=x', '-c', 'user.email=x@x', 'add', '-A');
    sh(dir, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '-m', 'one');
    file(join(dir, 'src', 'b.js'), 'two\n');
    sh(dir, 'add', '-A');
    sh(dir, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '-m', 'two');
    sh(dir, 'branch', 'feature');
    writeFileSync(join(dir, 'index.js'), 'changed, not committed\n');
    return dir;
  }

  it('previews a git repository: files, branch, and the uncommitted changes a copy won’t bring', async () => {
    const src = repo();
    const p = await previewCopy(src, wp, { git });
    expect(p).toMatchObject({ source: src, name: 'my-app', target: join(wp, 'my-app'), files: 2, git: { branch: 'main', uncommitted: 1 }, refused: null });
    expect(existsSync(join(wp, 'my-app'))).toBe(false); // looking copies nothing
  });

  it('knows a repository reached through a link is its own folder (macOS: /var is /private/var, where git reports it)', async () => {
    const src = repo();
    const link = join(root, 'linked');
    symlinkSync(join(root, 'outside'), link, 'junction');
    const p = await previewCopy(join(link, 'my-app'), wp, { git });
    expect(p).toMatchObject({ name: 'my-app', files: 2, git: { branch: 'main' }, refused: null });
    expect(src).not.toBe(p.source);
  });

  it('clones a repository with its history and branches; the original is untouched', async () => {
    const src = repo();
    const dest = await copyProject(await previewCopy(src, wp, { git }), git);
    expect(sh(dest, 'log', '--format=%s').split('\n')).toEqual(['two', 'one']);
    expect(sh(dest, 'branch', '-a')).toContain('feature');
    expect(readFileSync(join(dest, 'index.js'), 'utf8')).toBe('one\n');
    expect(readFileSync(join(src, 'index.js'), 'utf8')).toBe('changed, not committed\n');
  });

  it('copies a plain folder without dependency folders or a .git, ready for the git offer', async () => {
    const src = join(root, 'outside', 'notes');
    file(join(src, 'a.md'), 'hello\n');
    file(join(src, 'node_modules', 'dep', 'index.js'));
    file(join(src, 'dist', 'out.js'));
    const p = await previewCopy(src, wp, { git });
    expect(p).toMatchObject({ files: 1, git: null, refused: null });
    expect([...p.leftOut].sort()).toEqual(['dist', 'node_modules']);
    const dest = await copyProject(p, git);
    expect(readFileSync(join(dest, 'a.md'), 'utf8')).toBe('hello\n');
    expect(existsSync(join(dest, 'node_modules'))).toBe(false);
    expect(existsSync(join(dest, 'dist'))).toBe(false);
    expect(existsSync(join(src, 'node_modules'))).toBe(true);
  });

  it('copies under a free name when the name is taken', async () => {
    const src = join(root, 'outside', 'notes');
    file(join(src, 'a.md'));
    mkdirSync(join(wp, 'notes'));
    expect((await previewCopy(src, wp, { git })).name).toBe('notes 2');
  });

  it('refuses a folder that holds the Workplace, a folder inside a repository, and folders too big', async () => {
    expect((await previewCopy(root, wp, { git })).refused).toMatch(/The Workplace is inside/);
    const src = repo();
    expect((await previewCopy(join(src, 'src'), wp, { git })).refused).toMatch(/is inside the git repository/);
    const big = join(root, 'outside', 'big');
    for (let i = 0; i < 4; i++) file(join(big, `${i}.txt`));
    expect((await previewCopy(big, wp, { git, maxFiles: 3 })).refused).toMatch(/more than 3 files/);
    expect((await previewCopy(big, wp, { git, maxBytes: 2 })).refused).toMatch(/more than 0\.0 GB/);
  });

  it('leaves nothing behind when the copy fails', async () => {
    const src = join(root, 'outside', 'gone');
    file(join(src, 'a.md'));
    const p = await previewCopy(src, wp, { git });
    rmSync(src, { recursive: true });
    await expect(copyProject(p, git)).rejects.toThrow(/no longer there/);
    expect(existsSync(p.target)).toBe(false);
  });
});
