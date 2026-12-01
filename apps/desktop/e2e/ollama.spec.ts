import { existsSync, readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import { E2E_OLLAMA_HOST_ENV, E2E_OLLAMA_RELEASE_ENV, type OllamaState, type OllamaStatus } from '@insectoids/shared';
import { type AppWindow, type LaunchedApp, launchApp } from './support/launch';
import { ARCHIVE, type FakeRelease, freeLoopbackPort, startFakeRelease, startUserOllama, versionAt } from './support/ollama-release';

/**
 * Ollama, found or fetched (Phase 5 A3), through the app's real main process: the pinned-release download (resume,
 * checksums), the system tar, and `ollama serve` on loopback, against a fake release server and a fake `ollama`
 * script (see support/ollama-release.ts). The UI comes in A5; these drive `window.insectoids.ollama`.
 */

type Win = AppWindow & { __ollamaSeen?: OllamaStatus[] };

const api = {
  state: (win: Page): Promise<OllamaState> => win.evaluate(() => (globalThis as unknown as Win).insectoids.ollama.state()),
  recheck: (win: Page): Promise<OllamaState> => win.evaluate(() => (globalThis as unknown as Win).insectoids.ollama.recheck()),
  fetch: (win: Page): Promise<OllamaState> => win.evaluate(() => (globalThis as unknown as Win).insectoids.ollama.fetch()),
  start: (win: Page): Promise<OllamaState> => win.evaluate(() => (globalThis as unknown as Win).insectoids.ollama.start()),
  stop: (win: Page): Promise<OllamaState> => win.evaluate(() => (globalThis as unknown as Win).insectoids.ollama.stop()),
};

const record = (win: Page): Promise<void> =>
  win.evaluate(() => {
    const g = globalThis as unknown as Win;
    g.__ollamaSeen = [];
    g.insectoids.ollama.onChanged((s) => g.__ollamaSeen?.push(s.status));
  });
const seen = (win: Page): Promise<OllamaStatus[]> => win.evaluate(() => (globalThis as unknown as Win).__ollamaSeen ?? []);

function expectPlainWords(message: string): void {
  expect(message.trim().length).toBeGreaterThan(0);
  expect(message.length).toBeLessThan(400);
  expect(message).not.toMatch(/\n\s*at\s|\.(js|ts):\d+|node_modules|ECONNREFUSED/);
}

let release: FakeRelease | null = null;
let t: LaunchedApp | null = null;
let port = 0;

async function launch(opts: Parameters<typeof startFakeRelease>[0] = {}): Promise<LaunchedApp> {
  release = await startFakeRelease(opts);
  port = await freeLoopbackPort();
  t = await launchApp({ project: 'none', env: { [E2E_OLLAMA_RELEASE_ENV]: release.base, [E2E_OLLAMA_HOST_ENV]: `127.0.0.1:${port}` } });
  return t;
}

test.afterEach(async () => {
  await t?.close();
  t = null;
  await release?.close();
  release = null;
});

test('with no Ollama, the offer names it; fetching downloads, checks, unpacks and starts it on loopback; quitting stops it', async () => {
  const { win } = await launch();
  const s = await api.recheck(win);
  expect(s.status).toBe('missing');
  expect(s.offer).toMatchObject({ version: '0.40.13', licence: 'MIT', files: [ARCHIVE], downloadBytes: release!.archiveBytes, enoughSpace: true });
  expect(s.offer!.folder.replace(/\\/g, '/')).toMatch(/\/ollama\/0\.40\.13$/);
  expectPlainWords(s.message);
  // Looking never downloads.
  expect(release!.archiveRanges).toHaveLength(0);

  await record(win);
  const after = await api.fetch(win);
  expect(after).toMatchObject({ status: 'running', source: 'app', version: '0.40.13', canStop: true, progress: null, url: `http://127.0.0.1:${port}` });
  expect(await seen(win)).toEqual(expect.arrayContaining(['downloading', 'unpacking', 'starting', 'running']));
  expect(await versionAt(port)).toBe('0.40.13');
  const folder = after.offer?.folder ?? s.offer!.folder;
  expect(existsSync(folder)).toBe(true);
  // Only the unpacked copy is left: no archive, no temporary folder.
  expect(readdirSync(dirname(folder)).sort()).toEqual(['0.40.13']);

  expect(await api.stop(win)).toMatchObject({ status: 'stopped', source: 'app', canStart: true });
  expect(await versionAt(port)).toBeNull();
  expect(await api.start(win)).toMatchObject({ status: 'running', source: 'app' });

  await t!.close();
  t = null;
  await expect.poll(() => versionAt(port), { timeout: 15_000 }).toBeNull();
});

test('an interrupted download resumes where it stopped', async () => {
  const { win } = await launch({ dropFirstDownload: true });
  const first = await api.fetch(win);
  expect(first.status).toBe('error');
  expect(first.message).toMatch(/continues where it stopped/);
  expectPlainWords(first.message);
  expect(first.offer).not.toBeNull();

  const second = await api.fetch(win);
  expect(second.status).toBe('running');
  expect(release!.archiveRanges[0]).toBeUndefined();
  expect(release!.archiveRanges.at(-1)).toMatch(/^bytes=\d+-$/);
});

test('a download that does not match its checksum is refused and nothing is installed', async () => {
  const { win } = await launch({ wrongChecksum: true });
  const s = await api.fetch(win);
  expect(s.status).toBe('error');
  expect(s.message).toMatch(/doesn't match its checksum/);
  expectPlainWords(s.message);
  expect(existsSync(s.offer!.folder)).toBe(false);
  expect(await versionAt(port)).toBeNull();
});

test('an Ollama that will not start is explained in words', async () => {
  const { win } = await launch({ failToStart: true });
  const s = await api.fetch(win);
  expect(s).toMatchObject({ status: 'error', canStart: true });
  expect(s.message).toMatch(/Another program is already using port/);
  expectPlainWords(s.message);
});

test('a running Ollama is used as it is (never stopped by the app); one too old asks for an update', async () => {
  release = await startFakeRelease();
  port = await freeLoopbackPort();
  const user = await startUserOllama(port, '0.40.19');
  try {
    t = await launchApp({ project: 'none', env: { [E2E_OLLAMA_RELEASE_ENV]: release.base, [E2E_OLLAMA_HOST_ENV]: `127.0.0.1:${port}` } });
    const s = await api.recheck(t.win);
    expect(s).toMatchObject({ status: 'running', source: 'user', version: '0.40.19', canStop: false, offer: null });
    // Fetching does nothing while one runs; stopping leaves the user's alone.
    expect((await api.fetch(t.win)).status).toBe('running');
    expect(release.archiveRanges).toHaveLength(0);
    await api.stop(t.win);
    await t.close();
    t = null;
    expect(await versionAt(port)).toBe('0.40.19');
  } finally {
    await user.close();
  }

  const old = await startUserOllama(port, '0.12.0');
  try {
    t = await launchApp({ project: 'none', env: { [E2E_OLLAMA_RELEASE_ENV]: release.base, [E2E_OLLAMA_HOST_ENV]: `127.0.0.1:${port}` } });
    const s = await api.recheck(t.win);
    expect(s).toMatchObject({ status: 'too-old', source: 'user', version: '0.12.0', offer: null });
    expect(s.message).toMatch(/needs 0\.40\.13 or newer\. Update Ollama/);
  } finally {
    await t?.close();
    t = null;
    await old.close();
  }
});
