import AxeBuilder from '@axe-core/playwright';
import { type Page, expect, test } from '@playwright/test';
import { E2E_OLLAMA_HOST_ENV, E2E_OLLAMA_RELEASE_ENV, type ProviderView, type SetupState } from '@insectoids/shared';
import { type AppWindow, type LaunchedApp, launchApp } from './support/launch';
import { type FakeRelease, freeLoopbackPort, startFakeRelease, startUserOllama } from './support/ollama-release';

/**
 * The free local model, wired in (Phase 5 A5): the offer in the setup wizard and Settings → Local model, through the
 * UI, against the fake release (Ollama fetched by the app) or a fake "user's own" Ollama on a free loopback port.
 * Under e2e the computer is a fixed 12 GB NVIDIA laptop with 32 GB RAM, so the table offers Flint 40B first.
 * The real Ollama on 127.0.0.1:11434 is never touched.
 */

let t: LaunchedApp | null = null;
let release: FakeRelease | null = null;
let user: { close(): Promise<void> } | null = null;

test.afterEach(async () => {
  await t?.close();
  t = null;
  await user?.close();
  user = null;
  await release?.close();
  release = null;
});

const nav = (win: Page, name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const setupState = (win: Page): Promise<SetupState> => win.evaluate(() => (globalThis as unknown as AppWindow).insectoids.setup.state());
const providers = (win: Page): Promise<ProviderView[]> => win.evaluate(() => (globalThis as unknown as AppWindow).insectoids.providers.list());
const localItemDone = async (win: Page): Promise<boolean | undefined> => (await setupState(win)).checklist.find((i) => i.id === 'local-model')?.done;

/** The app fetches Ollama itself (it isn't on the computer). */
async function withoutOllama(opts: { onboarded?: boolean; env?: Record<string, string> } = {}): Promise<LaunchedApp> {
  release = await startFakeRelease();
  const port = await freeLoopbackPort();
  t = await launchApp({
    project: 'none',
    onboarded: opts.onboarded ?? true,
    env: { [E2E_OLLAMA_RELEASE_ENV]: release.base, [E2E_OLLAMA_HOST_ENV]: `127.0.0.1:${port}`, FAKE_OLLAMA_PULL_MS: '1500', ...opts.env },
  });
  return t;
}

/** The user's own Ollama already runs (it may have models). */
async function withUserOllama(env: Record<string, string> = {}): Promise<LaunchedApp> {
  release = await startFakeRelease();
  const port = await freeLoopbackPort();
  user = await startUserOllama(port, '0.40.19', { FAKE_OLLAMA_PULL_MS: '300', ...env });
  t = await launchApp({ project: 'none', env: { [E2E_OLLAMA_RELEASE_ENV]: release.base, [E2E_OLLAMA_HOST_ENV]: `127.0.0.1:${port}` } });
  return t;
}

async function openSettings(win: Page): Promise<void> {
  await nav(win, 'Settings').click();
  await expect(win.getByTestId('local-model')).toBeVisible({ timeout: 20_000 });
}

async function wizardToEngines(win: Page): Promise<void> {
  await win.getByRole('button', { name: 'Get started' }).click();
  await win.getByRole('button', { name: 'Use this folder' }).click();
  await expect(win.getByTestId('setup-step-label')).toHaveText(/Step 3 of 9 · AI engines/);
  await expect(win.getByTestId('local-model-offer-summary')).toBeVisible({ timeout: 20_000 });
}

test('setup wizard: the offer names Ollama and the model, sets them up with progress, and the local model becomes a managed provider', async () => {
  const { win } = await withoutOllama({ onboarded: false });
  await wizardToEngines(win);
  const offer = win.getByTestId('setup-local-model');
  await expect(win.getByTestId('local-model-hardware')).toContainText('NVIDIA GeForce RTX 4080 Laptop GPU with 12 GB, 32 GB RAM');
  // The pick is chosen, and the offer names what, how big and its licence: Ollama first, then the model.
  await expect(offer.getByTestId('local-model-option-flint:40b').getByRole('radio')).toBeChecked();
  const summary = offer.getByTestId('local-model-offer-summary');
  await expect(summary).toContainText(/First Ollama 0\.40\.13 is downloaded \(0\.0 GB, MIT licence, from Ollama's GitHub releases\)/);
  await expect(summary).toContainText(/Flint 40B \(23\.0 GB, Apache-2\.0 licence\) into Ollama's models folder/);
  // OpenCode runs local models; under e2e it isn't usable, so the note and its install (with consent) show.
  await expect(offer.getByTestId('local-model-opencode')).toBeVisible();
  // Nothing was downloaded before the yes.
  expect(release!.archiveRanges).toHaveLength(0);

  await offer.getByTestId('local-model-setup').click();
  await expect(offer.getByTestId('local-model-progress')).toBeVisible();
  await expect(offer.getByRole('progressbar', { name: 'Download progress' })).toBeVisible({ timeout: 20_000 });
  await expect(offer.getByText('The local model is ready')).toBeVisible({ timeout: 30_000 });
  await expect(offer).toContainText(/flint:40b is ready: about 50 words a second, 100% on the graphics card, and its tool call worked\./);
  expect(release!.archiveRanges.length).toBeGreaterThan(0);

  expect(await localItemDone(win)).toBe(true);
  const local = (await providers(win)).find((p) => p.id === 'local-model');
  expect(local).toMatchObject({ managed: 'local-model', preset: 'ollama', local: true, status: 'ready', limits: { contextLength: 32_768, tools: true } });
  expect(local?.models.standard).toBe('insectoids-flint-40b');

  // The next step lists it as a provider, kept by Settings → Local model.
  await win.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(win.getByTestId('provider-local-model-managed')).toBeVisible();
  await expect(win.getByTestId('provider-local-model').getByRole('button', { name: /Hold to remove/ })).toHaveCount(0);
});

test('"Not now" moves on, downloads nothing, and leaves the item on the checklist', async () => {
  const { win } = await withoutOllama({ onboarded: false });
  await wizardToEngines(win);
  await win.getByTestId('local-model-not-now').click();
  await expect(win.getByTestId('setup-step-label')).toHaveText(/Step 4 of 9 · Providers/);
  expect(release!.archiveRanges).toHaveLength(0);
  const item = (await setupState(win)).checklist.find((i) => i.id === 'local-model');
  expect(item).toMatchObject({ done: false, label: 'Set up a free local model on this computer (optional)' });
});

test('Settings: the user’s Ollama is used as it is; set up, switch, and remove models with their size shown', async () => {
  const { win } = await withUserOllama({ FAKE_OLLAMA_MODELS: 'qwen3:8b' });
  await openSettings(win);
  const section = win.getByTestId('local-model');
  await expect(section.getByTestId('local-model-none')).toBeVisible();
  await expect(section.getByTestId('local-model-ollama-status')).toContainText("It's your own Ollama, so the app never stops it.");
  await expect(section.getByTestId('local-model-ollama-stop')).toHaveCount(0);
  await expect(section.getByTestId('local-model-option-qwen3:8b')).toContainText('already downloaded');

  // Set up the one already there: nothing to download, only checked.
  await section.getByTestId('local-model-option-qwen3:8b').click();
  await expect(section.getByTestId('local-model-offer-summary')).toContainText('Qwen3 8B is already downloaded, so it is only checked: a short speed test and one tool call.');
  await expect(section.getByTestId('local-model-setup')).toHaveText(/Set up Qwen3 8B/);
  await section.getByTestId('local-model-setup').click();
  await expect(section.getByTestId('local-model-current')).toContainText('In use: qwen3:8b', { timeout: 30_000 });
  await expect(section.getByTestId('local-model-current')).toContainText('16,384 words of context');

  // Switch to another option; the one in use isn't offered again.
  await expect(section.getByTestId('local-model-option-qwen3:8b')).toHaveCount(0);
  await section.getByTestId('local-model-option-qwen3:4b').click();
  await expect(section.getByTestId('local-model-setup')).toHaveText(/Switch to Qwen3 4B/);
  await section.getByTestId('local-model-setup').click();
  await expect(section.getByTestId('local-model-current')).toContainText('In use: qwen3:4b', { timeout: 30_000 });
  expect((await providers(win)).find((p) => p.id === 'local-model')?.models.light).toBe('insectoids-qwen3-4b');

  // Remove a model not in use: the confirmation names its size; the local model stays.
  await section.getByTestId('local-model-remove-qwen3:8b').click();
  const dialog = win.getByTestId('local-model-remove-dialog');
  await expect(dialog).toContainText('Remove qwen3:8b?');
  await expect(dialog).toContainText('This frees about 4.8 GB on this computer.');
  await dialog.getByTestId('local-model-remove-confirm').click();
  await expect(section.getByTestId('local-model-installed-qwen3:8b')).toHaveCount(0);
  await expect(section.getByTestId('local-model-current')).toBeVisible();

  // Remove the one in use: the dialog says local work stops; the provider goes with it.
  await section.getByTestId('local-model-remove-qwen3:4b').click();
  await expect(dialog).toContainText('The hive uses it');
  await dialog.getByTestId('local-model-remove-confirm').click();
  await expect(section.getByTestId('local-model-none')).toBeVisible();
  expect((await providers(win)).some((p) => p.id === 'local-model')).toBe(false);
  expect(await localItemDone(win)).toBe(false);
});

test('Settings: an Ollama the app fetched and started can be stopped and started again', async () => {
  const { win } = await withoutOllama();
  await openSettings(win);
  const section = win.getByTestId('local-model');
  await section.getByTestId('local-model-option-qwen3:4b').click();
  await section.getByTestId('local-model-setup').click();
  await expect(section.getByTestId('local-model-current')).toContainText('In use: qwen3:4b', { timeout: 30_000 });
  await expect(section.getByTestId('local-model-ollama-status')).toContainText('started by the app');
  await section.getByTestId('local-model-ollama-stop').click();
  await expect(section.getByTestId('local-model-ollama-status')).toContainText('installed but not running');
  await section.getByTestId('local-model-ollama-start').click();
  await expect(section.getByTestId('local-model-ollama-status')).toContainText('started by the app', { timeout: 20_000 });
});

test('a model that fails its check is explained, the smaller one is offered, and nothing is kept', async () => {
  const { win } = await withUserOllama({ FAKE_OLLAMA_NO_TOOLS: '1' });
  await openSettings(win);
  const section = win.getByTestId('local-model');
  await section.getByTestId('local-model-setup').click();
  await expect(section.getByText("The local model couldn't be set up")).toBeVisible({ timeout: 30_000 });
  await expect(section).toContainText("flint:40b can't call tools, which the hive's insects need, so it wasn't set up.");
  await expect(section.getByRole('button', { name: /^Try MiMo V2\.6 9B \(6\.6 GB, MIT\)$/ })).toBeVisible();
  await expect(section.getByTestId('local-model-none')).toBeVisible();
  expect((await providers(win)).some((p) => p.id === 'local-model')).toBe(false);
});

for (const theme of ['dark', 'light'] as const) {
  test(`the offer and Settings → Local model pass axe in the ${theme} theme`, async () => {
    const { win } = await withUserOllama({ FAKE_OLLAMA_MODELS: 'qwen3:8b' });
    await win.emulateMedia({ reducedMotion: 'reduce' });
    const toggle = win.getByRole('button', { name: /^Switch to (dark|light) theme$/ });
    if ((await toggle.getAttribute('aria-label')) === `Switch to ${theme} theme`) await toggle.click();
    await expect(win.locator('html')).toHaveAttribute('data-theme', theme);
    await openSettings(win);
    const section = win.getByTestId('local-model');
    const scan = async (): Promise<string[]> => {
      const r = await new AxeBuilder({ page: win }).setLegacyMode(true).include('[data-testid="local-model"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
      return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
    };
    expect(await scan()).toEqual([]);
    // With a model in use, the installed list, and the remove dialog open.
    await section.getByTestId('local-model-option-qwen3:8b').click();
    await section.getByTestId('local-model-setup').click();
    await expect(section.getByTestId('local-model-current')).toBeVisible({ timeout: 30_000 });
    expect(await scan()).toEqual([]);
    await section.getByTestId('local-model-remove-qwen3:8b').click();
    const dialog = await new AxeBuilder({ page: win }).setLegacyMode(true).include('[data-testid="local-model-remove-dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    expect(dialog.violations.map((v) => v.id)).toEqual([]);
  });
}
