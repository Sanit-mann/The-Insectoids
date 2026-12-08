import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { type Page, expect, test } from '@playwright/test';
import { type AppWindow, type LaunchedApp, launchApp } from './support/launch';

/**
 * Any folder as a project. The folder dialog can't be clicked in a test, so INSECTOIDS_E2E_PICK_PROJECT names the
 * folder it "picks". A folder that isn't a git repository gets an offer that says what making it one does (what the
 * first commit holds, what stays out), and only the user's yes changes anything: in setup and on the Queen screen.
 */
let t: LaunchedApp | null = null;
let root = '';

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'insectoids-e2e-anyfolder-'));
});
test.afterEach(async () => {
  await t?.close();
  t = null;
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

/** A plain folder (no git) with code, a dependency folder and a secret. */
function plainFolder(name = 'my notes app'): string {
  const dir = join(root, name);
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'node_modules', 'dep'), { recursive: true });
  writeFileSync(join(dir, 'index.js'), 'console.log("hi")\n');
  writeFileSync(join(dir, 'src', 'notes.js'), 'export const notes = [];\n');
  writeFileSync(join(dir, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');
  writeFileSync(join(dir, '.env'), 'TOKEN=abc\n');
  return dir;
}

const git = (dir: string, ...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
const project = (win: Page) => win.evaluate(async () => (await (globalThis as unknown as AppWindow).insectoids.hive.snapshot()).project);

test('setup: a plain folder gets the offer, and yes makes it a git repository the hive opens', async () => {
  const dir = plainFolder();
  t = await launchApp({ project: 'none', onboarded: false, env: { INSECTOIDS_E2E_PICK_PROJECT: dir } });
  const { win } = t;
  await win.getByRole('button', { name: 'Get started' }).click();
  await win.getByRole('button', { name: 'Use this folder' }).click();
  await win.getByRole('button', { name: 'Next', exact: true }).click();
  await win.getByRole('button', { name: 'Skip for now' }).click();
  await win.getByRole('button', { name: 'Skip for now' }).click();
  await expect(win.getByTestId('setup-step-label')).toHaveText('Step 6 of 9 · First project');

  await win.getByRole('button', { name: 'Choose project folder…' }).click();
  const offer = win.getByTestId('git-init-offer');
  await expect(offer).toBeVisible();
  await expect(offer.getByRole('heading', { name: 'Make this folder a git repository?' })).toBeVisible();
  await expect(offer).toContainText(dir);
  await expect(offer.getByTestId('git-init-commit')).toContainText('Makes a first commit of 2 files');
  await expect(offer.getByTestId('git-init-left-out')).toContainText('node_modules (1 file)');
  await expect(offer.getByTestId('git-init-left-out')).toContainText('1 secret-looking file (.env)');
  // Looking changed nothing.
  expect(existsSync(join(dir, '.git'))).toBe(false);
  const axe = await new AxeBuilder({ page: win }).setLegacyMode(true).include('[data-testid="git-init-offer"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);

  await offer.getByTestId('git-init-confirm').click();
  await expect(win.getByTestId('setup-project')).toContainText('my notes app', { timeout: 30_000 });
  await expect(offer).toHaveCount(0);
  expect((await project(win))?.name).toBe('my notes app');
  expect(git(dir, 'ls-files').split('\n').sort()).toEqual(['index.js', 'src/notes.js']);
  expect(existsSync(join(dir, '.env'))).toBe(true);
  expect(git(dir, 'status', '--porcelain')).toBe('');
});

test('Queen screen: "Not this folder" changes nothing; an empty folder becomes a project too', async () => {
  const dir = join(root, 'brand new');
  mkdirSync(dir);
  t = await launchApp({ project: 'none', env: { INSECTOIDS_E2E_PICK_PROJECT: dir } });
  const { win } = t;
  await win.getByRole('button', { name: 'Choose project folder' }).click();
  const offer = win.getByTestId('git-init-offer');
  await expect(offer.getByTestId('git-init-commit')).toContainText('Makes an empty first commit (the folder has no files yet)');
  await offer.getByRole('button', { name: 'Not this folder' }).click();
  await expect(offer).toHaveCount(0);
  expect(existsSync(join(dir, '.git'))).toBe(false);
  expect(await project(win)).toBeNull();

  // The window can't make a folder a repository without having been offered it.
  expect(await win.evaluate(() => (globalThis as unknown as AppWindow).insectoids.hive.initProject())).toEqual({ ok: false, error: 'Choose the folder again first.' });

  await win.getByRole('button', { name: 'Choose project folder' }).click();
  await win.getByTestId('git-init-confirm').click();
  await expect(win.getByLabel('Message the Queen')).toBeVisible({ timeout: 30_000 });
  expect((await project(win))?.name).toBe('brand new');
  expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
});

test('a git repository still opens straight away, with no offer', async () => {
  const dir = plainFolder('already git');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '--allow-empty', '-m', 'first');
  t = await launchApp({ project: 'none', env: { INSECTOIDS_E2E_PICK_PROJECT: dir } });
  await t.win.getByRole('button', { name: 'Choose project folder' }).click();
  await expect(t.win.getByLabel('Message the Queen')).toBeVisible({ timeout: 30_000 });
  await expect(t.win.getByTestId('git-init-offer')).toHaveCount(0);
  expect((await project(t.win))?.name).toBe('already git');
});
