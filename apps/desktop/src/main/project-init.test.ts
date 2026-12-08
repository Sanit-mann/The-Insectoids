import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Git, folderState, initProject, previewInit, secretName } from './project-init';

/**
 * Any folder as a project: real git in throwaway folders, with git's global and system settings switched off (this
 * computer's own name, email or default branch never leak in). `identity` sets a global name and email.
 */
let root: string;
let globalConfig: string;
const gitWith = (identity: boolean): Git => async (args, cwd) => {
  writeFileSync(globalConfig, identity ? '[user]\n\tname = Ada\n\temail = ada@example.com\n' : '');
  return execFileSync('git', [...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1' } });
};
const git = gitWith(false);
const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
const file = (p: string, text = 'x\n'): void => {
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, text);
};
const KEY = ['-----BEGIN', 'RSA PRIVATE KEY-----', '\nabc\n'].join(' ');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'insectoids-init-'));
  globalConfig = join(root, 'gitconfig');
  writeFileSync(globalConfig, '');
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

/** A project folder with code, a dependency folder, build output, secrets and an example env. */
function sampleFolder(): string {
  const dir = join(root, 'my app');
  file(join(dir, 'index.js'), 'console.log(1)\n');
  file(join(dir, 'src', 'lib.js'), 'export const a = 1;\n');
  file(join(dir, '.env.example'), 'TOKEN=\n');
  file(join(dir, '.env'), 'TOKEN=abc\n');
  file(join(dir, 'config', 'deploy.pem'), 'pem\n');
  file(join(dir, 'notes.txt'), `keep this safe ${KEY}`);
  file(join(dir, 'node_modules', 'left-pad', 'index.js'));
  file(join(dir, 'node_modules', 'left-pad', 'package.json'));
  file(join(dir, 'dist', 'bundle.js'));
  return dir;
}

describe('the folder’s state', () => {
  it('tells a plain folder, a repository without a first commit, and a repository apart (also from inside one)', async () => {
    const plain = join(root, 'plain');
    mkdirSync(plain);
    expect(await folderState(plain, git)).toEqual({ state: 'not-git' });
    sh(plain, 'init', '-q');
    expect((await folderState(plain, git)).state).toBe('no-commits');
    sh(plain, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '--allow-empty', '-m', 'first');
    expect((await folderState(plain, git)).state).toBe('repo');
    mkdirSync(join(plain, 'sub'));
    const inside = await folderState(join(plain, 'sub'), git);
    expect(inside.state).toBe('repo');
  });
});

describe('the preview, before anything happens', () => {
  it('counts what the first commit holds and names what stays out: dependency and build folders, secrets by name and content', () => {
    const dir = sampleFolder();
    const p = previewInit(dir, 'not-git', { home: join(root, 'home') });
    expect(p.refused).toBeNull();
    // index.js, src/lib.js, .env.example
    expect(p.files).toBe(3);
    expect(p.leftOut.folders).toEqual([
      { name: 'node_modules', files: 2 },
      { name: 'dist', files: 1 },
    ]);
    expect(p.leftOut.secretCount).toBe(3);
    expect([...p.leftOut.secrets].sort()).toEqual(['.env', 'config/deploy.pem', 'notes.txt']);
    expect(existsSync(join(dir, '.git'))).toBe(false); // looking changes nothing
  });

  it('refuses the home folder, a drive root, and folders too big to be one project', () => {
    const dir = sampleFolder();
    expect(previewInit(dir, 'not-git', { home: dir }).refused).toMatch(/is your home folder\. Pick the folder of one project inside it\./);
    expect(previewInit('C:\\', 'not-git', { platform: 'win32', home: 'C:\\Users\\me' }).refused).toMatch(/is the root of a drive/);
    expect(previewInit('/', 'not-git', { platform: 'linux', home: '/home/me' }).refused).toMatch(/is the root of a drive/);
    expect(previewInit(dir, 'not-git', { home: join(root, 'home'), maxFiles: 2 }).refused).toMatch(/holds more than 2 files/);
    expect(previewInit(dir, 'not-git', { home: join(root, 'home'), maxBytes: 10 }).refused).toMatch(/more than 0\.0 GB of files to commit/);
  });

  it('knows secret-looking names, and keeps examples and public keys', () => {
    for (const n of ['.env', '.env.local', 'id_rsa', 'server.key', 'cert.pfx', '.npmrc', 'service-account-prod.json']) expect(secretName(n), n).toBe(true);
    for (const n of ['.env.example', '.env.sample', 'id_rsa.pub', 'keys.md', 'package.json']) expect(secretName(n), n).toBe(false);
  });
});

describe('making it a git repository (after the user’s yes)', () => {
  it('runs git init on main and commits what the preview showed; secrets and dependency folders stay on disk, out of git', async () => {
    const dir = sampleFolder();
    const p = previewInit(dir, 'not-git', { home: join(root, 'home') });
    await initProject(dir, p, git);
    expect((await folderState(dir, git)).state).toBe('repo');
    expect(sh(dir, 'branch', '--show-current')).toBe('main');
    expect(sh(dir, 'ls-files').split('\n').sort()).toEqual(['.env.example', 'index.js', 'src/lib.js']);
    // Still on disk, still out of git, also for the hive's later commits (git's own exclude list).
    for (const f of ['.env', 'config/deploy.pem', 'notes.txt', 'node_modules/left-pad/index.js']) expect(existsSync(join(dir, f)), f).toBe(true);
    expect(sh(dir, 'status', '--porcelain')).toBe('');
    // No file of the user's was added: no new .gitignore.
    expect(existsSync(join(dir, '.gitignore'))).toBe(false);
    expect(readFileSync(join(dir, '.git', 'info', 'exclude'), 'utf8')).toContain('/notes.txt');
    // git had no name or email here: the hive's identity, for this commit only.
    expect(sh(dir, 'log', '-1', '--format=%an <%ae>|%s')).toBe('The Insectoids <hive@insectoids.local>|First commit (made by The Insectoids when you chose this folder)');
    // …and nothing is saved in the repository's settings (git exits with an error when it finds no such key).
    expect(() => sh(dir, 'config', '--local', '--get-regexp', 'user')).toThrow();
  });

  it('uses the user’s own git name when set', async () => {
    const dir = join(root, 'mine');
    file(join(dir, 'a.txt'));
    await initProject(dir, previewInit(dir, 'not-git', { home: join(root, 'home') }), gitWith(true));
    expect(sh(dir, 'log', '-1', '--format=%an <%ae>')).toBe('Ada <ada@example.com>');
  });

  it('works for an empty folder: an empty first commit', async () => {
    const dir = join(root, 'new project');
    mkdirSync(dir);
    const p = previewInit(dir, 'not-git', { home: join(root, 'home') });
    expect(p).toMatchObject({ files: 0, refused: null });
    await initProject(dir, p, git);
    expect((await folderState(dir, git)).state).toBe('repo');
    expect(sh(dir, 'ls-files')).toBe('');
  });

  it('gives a repository without commits its first commit, without running git init again', async () => {
    const dir = join(root, 'started');
    file(join(dir, 'a.txt'));
    sh(dir, 'init', '-q', '-b', 'trunk');
    const p = previewInit(dir, 'no-commits', { home: join(root, 'home') });
    await initProject(dir, p, git);
    expect(sh(dir, 'branch', '--show-current')).toBe('trunk');
    expect(sh(dir, 'ls-files')).toBe('a.txt');
  });

  it('leaves a .gitignore the folder already has as it is', async () => {
    const dir = join(root, 'ignored');
    file(join(dir, '.gitignore'), 'tmp/\n');
    file(join(dir, 'tmp', 'x.txt'));
    file(join(dir, 'a.txt'));
    await initProject(dir, previewInit(dir, 'not-git', { home: join(root, 'home') }), git);
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('tmp/\n');
    expect(sh(dir, 'ls-files').split('\n').sort()).toEqual(['.gitignore', 'a.txt']);
  });

  it('says so in words when the folder is gone', async () => {
    await expect(initProject(join(root, 'gone'), { state: 'not-git', secretPaths: [] }, git)).rejects.toThrow(/does not exist/);
  });
});
