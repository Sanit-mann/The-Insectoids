import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { type Page, expect, test } from '@playwright/test';
import type { SetupState } from '@insectoids/shared';
import { type AppWindow, type LaunchedApp, launchApp } from './support/launch';

/**
 * The Workplace (Onboarding 08-D10): one folder holds the Brain, every project and the hive's files.
 *   Workplace\Brain, Workplace\<project>, Workplace\.hive\<project>
 * Under e2e the default Workplace is a throwaway folder in the test profile. INSECTOIDS_E2E_PICK_PROJECT names the
 * folder the folder dialog would return.
 */
let t: LaunchedApp | null = null;
let root = '';
test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'insectoids-e2e-workplace-'));
});
test.afterEach(async () => {
  await t?.close();
  t = null;
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

const setupState = (win: Page): Promise<SetupState> => win.evaluate(() => (globalThis as unknown as AppWindow).insectoids.setup.state());
const project = (win: Page) => win.evaluate(async () => (await (globalThis as unknown as AppWindow).insectoids.hive.snapshot()).project);
const git = (dir: string, ...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();

test('setup step 2 makes the Workplace, and the new Brain goes in Workplace\\Brain', async () => {
  t = await launchApp({ project: 'none', onboarded: false });
  const { win } = t;
  await win.getByRole('button', { name: 'Get started' }).click();
  await expect(win.getByTestId('setup-step-label')).toHaveText('Step 2 of 9 · Workplace');
  const before = await setupState(win);
  expect(before.workplaceDir).toBeNull();
  await expect(win.getByTestId('workplace-dir')).toHaveText(before.defaultWorkplaceDir);
  expect(existsSync(before.defaultWorkplaceDir)).toBe(false); // a suggestion: nothing is made yet
  const axe = await new AxeBuilder({ page: win }).setLegacyMode(true).include('[data-testid="workplace"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);

  await win.getByRole('button', { name: 'Use this folder' }).click();
  await expect(win.getByTestId('setup-step-label')).toHaveText('Step 3 of 9 · AI engines', { timeout: 30_000 });
  const after = await setupState(win);
  expect(after.workplaceDir).toBe(before.defaultWorkplaceDir);
  expect(after.brainDir.toLowerCase()).toBe(join(before.defaultWorkplaceDir, 'Brain').toLowerCase());
  expect(existsSync(join(before.defaultWorkplaceDir, 'Brain'))).toBe(true);
  expect(after.checklist.find((i) => i.id === 'workplace')?.done).toBe(true);
});

test('Queen screen: a new project by name is made in the Workplace, and its working copies go in Workplace\\.hive', async () => {
  t = await launchApp({ project: 'none' });
  const { win } = t;
  // A setup from before the Workplace: no "New project" until one is chosen (Settings or the checklist).
  await expect(win.getByRole('heading', { name: 'Choose a project for the hive' })).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('new-project')).toHaveCount(0);
  expect((await win.evaluate(() => (globalThis as unknown as AppWindow).insectoids.setup.useDefaultWorkplace())).ok).toBe(true);
  const wp = (await setupState(win)).workplaceDir!;
  await win.reload();

  const form = win.getByTestId('new-project');
  await expect(form).toContainText(wp);
  // A bad name is refused in words and nothing is made.
  await form.getByLabel('New project').fill('what?');
  await form.getByTestId('new-project-create').click();
  await expect(win.getByTestId('project-chooser')).toContainText("can't contain");
  expect(readdirSync(wp).filter((n) => !['Brain', '.hive'].includes(n))).toEqual([]);

  await form.getByLabel('New project').fill('Recipe site');
  await form.getByTestId('new-project-create').click();
  await expect(win.getByLabel('Message the Queen')).toBeVisible({ timeout: 30_000 });
  const p = await project(win);
  expect(p?.name).toBe('Recipe site');
  expect(p?.path.toLowerCase()).toBe(join(wp, 'Recipe site').toLowerCase());
  expect(git(join(wp, 'Recipe site'), 'branch', '--show-current')).toBe('main');

  // A goal's card works in Workplace\.hive\Recipe site, never inside the project folder.
  await win.evaluate(() => (globalThis as unknown as AppWindow).insectoids.hive.command({ type: 'setManagers', scoutBeforePlanning: false }));
  expect(await win.evaluate(() => (globalThis as unknown as AppWindow).insectoids.hive.command({ type: 'submitGoal', text: 'Say hello' }))).toEqual({ ok: true });
  await expect
    .poll(
      async () =>
        win.evaluate(async () => {
          const hive = (globalThis as unknown as AppWindow).insectoids.hive;
          const s = await hive.snapshot();
          const plan = s.approvals.find((a) => a.kind === 'plan' && a.status === 'waiting');
          if (plan) await hive.command({ type: 'approve', approvalId: plan.id });
          return s.cards.some((c) => c.status !== 'open');
        }),
      { timeout: 60_000 },
    )
    .toBe(true);
  await expect.poll(() => existsSync(join(wp, '.hive', 'Recipe site', 'worktrees')), { timeout: 60_000 }).toBe(true);
  expect(readdirSync(join(wp, 'Recipe site')).filter((n) => n !== '.git')).toEqual([]);
});

test('a git repository from outside is cloned in with its history; the original stays as it was', async () => {
  const src = join(root, 'Code', 'my-app');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'index.js'), 'one\n');
  git(src, 'init', '-q', '-b', 'main');
  git(src, 'add', '-A');
  git(src, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '-m', 'first');
  writeFileSync(join(src, 'index.js'), 'not committed\n');
  t = await launchApp({ project: 'none', env: { INSECTOIDS_E2E_PICK_PROJECT: src } });
  const { win } = t;
  expect((await win.evaluate(() => (globalThis as unknown as AppWindow).insectoids.setup.useDefaultWorkplace())).ok).toBe(true);
  const wp = (await setupState(win)).workplaceDir!;
  await win.reload();

  await win.getByRole('button', { name: 'Open a folder…' }).click();
  const copy = win.getByTestId('copy-offer');
  await expect(copy.getByTestId('copy-offer-what')).toContainText('Copies the git repository with its history (1 file');
  await expect(copy.getByTestId('copy-offer-what')).toContainText('branch main');
  await expect(copy.getByTestId('copy-offer-uncommitted')).toContainText("1 uncommitted change won't come along");
  await copy.getByTestId('copy-offer-confirm').click();

  await expect(win.getByLabel('Message the Queen')).toBeVisible({ timeout: 30_000 });
  const copied = join(wp, 'my-app');
  expect((await project(win))?.path.toLowerCase()).toBe(copied.toLowerCase());
  expect(git(copied, 'log', '--format=%s')).toBe('first');
  expect(git(src, 'status', '--porcelain')).toBe('M index.js');

});

test('picking the Workplace itself as a project is refused in words', async () => {
  const wp = join(root, 'My Workplace');
  t = await launchApp({ project: 'none', env: { INSECTOIDS_E2E_PICK_WORKPLACE: wp, INSECTOIDS_E2E_PICK_PROJECT: wp } });
  const { win } = t;
  expect((await win.evaluate(() => (globalThis as unknown as AppWindow).insectoids.setup.pickWorkplace())).ok).toBe(true);
  expect((await setupState(win)).workplaceDir).toBe(wp);
  await win.reload();
  await win.getByRole('button', { name: 'Open a folder…' }).click();
  await expect(win.getByTestId('project-chooser')).toContainText('That is the Workplace itself');
  expect(await project(win)).toBeNull();
});
