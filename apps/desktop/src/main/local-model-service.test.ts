import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type HardwareInfo, LOCAL_MODEL_PROVIDER_ID, type LocalModelOverview, type OllamaState } from '@insectoids/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalModelService } from './local-model-service';
import { LocalModelSetup } from './ollama/local-model';
import { ProvidersStore } from './providers';
import { readyProviders } from './ready-providers';

/** The same fake Ollama API the e2e tests use, in-process. */
const { createFakeOllama } = createRequire(import.meta.url)('../../e2e/support/fake-ollama-server.cjs') as {
  createFakeOllama: (env: Record<string, string>) => { server: Server; models: Map<string, unknown> };
};

const GIB = 1024 ** 3;
const HW: HardwareInfo = {
  os: 'win32',
  arch: 'x64',
  cpu: { model: 'Test CPU', cores: 24 },
  ramBytes: 32 * GIB,
  gpus: [
    {
      vendor: 'nvidia',
      name: 'NVIDIA GeForce RTX 4080 Laptop GPU',
      memoryBytes: 12 * GIB,
      sharedMemory: false,
      integrated: false,
      ollama: 'yes',
      ollamaWhy: null,
      computeCapability: '8.9',
      driverVersion: '616.92',
      source: 'test',
    },
  ],
  disk: { path: 'C:\\', freeBytes: 500 * GIB },
  notes: [],
  checkedAt: 1,
};

const ollamaState = (over: Partial<OllamaState>): OllamaState => ({
  status: 'running',
  source: 'user',
  version: '0.40.19',
  url: '',
  offer: null,
  progress: null,
  canStart: false,
  canStop: false,
  message: 'Ollama 0.40.19 is running.',
  checkedAt: 1,
  ...over,
});

let dir: string;
let fake: { server: Server; models: Map<string, unknown> };
let url: string;
let ollama: { state: OllamaState; url: string; recheck: () => Promise<OllamaState>; fetch: () => Promise<OllamaState>; cancel: () => OllamaState; fetched: number };
let providers: ProvidersStore;
let engineChecks: number;
let pushed: LocalModelOverview[];
let opencodeCard: { state: string; message: string } | null;

async function startFake(env: Record<string, string> = {}): Promise<void> {
  fake = createFakeOllama({ FAKE_OLLAMA_PULL_MS: '30', ...env });
  await new Promise<void>((r) => fake.server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'insectoids-local-model-'));
  await startFake();
  providers = new ProvidersStore({ dir });
  engineChecks = 0;
  pushed = [];
  opencodeCard = { state: 'signed-out', message: 'Add an API provider…' };
  ollama = {
    state: ollamaState({}),
    get url() {
      return url;
    },
    fetched: 0,
    recheck: async () => ollama.state,
    fetch: async () => {
      ollama.fetched++;
      ollama.state = ollamaState({ source: 'app', version: '0.40.13', canStop: true });
      return ollama.state;
    },
    cancel: () => ollama.state,
  };
});
afterEach(async () => {
  await new Promise<void>((r) => {
    fake.server.closeAllConnections();
    fake.server.close(() => r());
  });
  rmSync(dir, { recursive: true, force: true });
});

function service(): LocalModelService {
  const setup = new LocalModelSetup({
    baseUrl: () => url,
    ensureRunning: async () => ollama.state,
    fetch: (i, init) => fetch(i, init),
    onChange: () => undefined,
    now: () => 5_000,
  });
  return new LocalModelService({
    ollama,
    setup,
    providers,
    hardware: async () => HW,
    today: () => '2026-12-01',
    dir,
    fetch: (i, init) => fetch(i, init),
    opencode: async () => opencodeCard,
    recheckEngines: async () => {
      engineChecks++;
    },
    onChange: (o) => pushed.push(o),
    now: () => 5_000,
  });
}

describe('the offer', () => {
  it('names the pick for this computer, every option with its size, licence and reason, and what is already there', async () => {
    fake.models.set('qwen3:8b', { size: 5.2e9, digest: '500a1f067a9f0000', capabilities: ['completion', 'tools'], numCtx: null });
    const o = await service().overview();
    expect(o.hardware?.summary).toBe('NVIDIA GeForce RTX 4080 Laptop GPU with 12 GB, 32 GB RAM, 500 GB free');
    expect(o.pick).toBe('flint:40b');
    expect(o.options.map((x) => x.model)).toEqual(['flint:40b', 'mimo-v2.6:9b', 'qwen3-coder:30b', 'qwen3:8b', 'qwen3:4b']);
    const flint = o.options[0]!;
    expect(flint).toMatchObject({ label: 'Flint 40B', licence: 'Apache-2.0', placement: 'split', checked: true, installed: false });
    expect(flint.reason).toMatch(/12 GB\) and 32 GB RAM together/);
    expect(o.options.find((x) => x.model === 'qwen3:8b')?.installed).toBe(true);
    expect(o.options.find((x) => x.model === 'mimo-v2.6:9b')?.checked).toBe(false);
    expect(o.installed).toEqual([{ name: 'qwen3:8b', sizeBytes: 5_200_000_000, appCopy: false, inUse: false }]);
    expect(o).toMatchObject({ current: null, opencode: { state: 'signed-out' }, ollama: { status: 'running' } });
  });
});

describe('OpenCode, checked after the offer was read', () => {
  it('reads OpenCode again when the hive changes, and the window hears of it only when it moved', async () => {
    opencodeCard = null; // the hive hasn't looked at its engines yet
    const svc = service();
    expect((await svc.overview()).opencode).toBeNull();
    opencodeCard = { state: 'missing', message: 'OpenCode isn’t installed.' };
    pushed.length = 0;
    svc.hiveChanged();
    svc.hiveChanged(); // a burst of changes reads once
    await new Promise((r) => setTimeout(r, 700));
    expect(pushed.at(-1)?.opencode).toEqual({ state: 'missing', message: 'OpenCode isn’t installed.' });
    const count = pushed.length;
    svc.hiveChanged();
    await new Promise((r) => setTimeout(r, 700));
    expect(pushed).toHaveLength(count);
  });
});

describe('setting up a model', () => {
  it('makes a checked model the managed provider, with its context length and tools, and the engines are checked again', async () => {
    const s = service();
    const o = await s.setup('qwen3:8b');
    expect(o.setup.status).toBe('ready');
    expect(ollama.fetched).toBe(0);
    const p = providers.get(LOCAL_MODEL_PROVIDER_ID)!;
    expect(p).toEqual({
      id: 'local-model',
      label: 'Local model (Qwen3 8B)',
      preset: 'ollama',
      baseUrl: `${url}/v1`,
      secretRef: null,
      models: { strongest: 'insectoids-qwen3-8b', standard: 'insectoids-qwen3-8b', light: 'insectoids-qwen3-8b' },
      enabled: true,
      limits: { contextLength: 16_384, tools: true, tier: 'light' },
      managed: 'local-model',
    });
    // The check counts as the provider's test, so the hive may use it right away.
    const ready = readyProviders(providers.views(() => false));
    expect(ready).toEqual([{ id: 'local-model', label: 'Local model (Qwen3 8B)', local: true, models: p.models, limits: { contextLength: 16_384, tools: true, tier: 'light' } }]);
    expect(engineChecks).toBe(1);
    expect(existsSync(join(dir, 'local-model.json'))).toBe(true);
    expect(o.current).toMatchObject({ enabled: true, checkedAt: 5_000, result: { model: 'qwen3:8b', copy: 'insectoids-qwen3-8b', contextLength: 16_384 } });
    expect(o.installed.map((m) => [m.name, m.appCopy, m.inUse])).toEqual([
      ['qwen3:8b', false, true],
      ['insectoids-qwen3-8b:latest', true, true],
    ]);
    expect(s.ready).toBe(true);
    expect(pushed.at(-1)?.current?.result.model).toBe('qwen3:8b');
  });

  it('refuses a model the table doesn’t offer for this computer, and downloads nothing', async () => {
    const o = await service().setup('devstral:24b');
    expect(o.setup).toMatchObject({ status: 'failed', model: 'devstral:24b' });
    expect(o.setup.message).toMatch(/isn't one of the models the app offers for this computer, so nothing was downloaded/);
    expect(fake.models.size).toBe(0);
    expect(providers.all()).toEqual([]);
  });

  it('fetches Ollama first when it is missing (the offer named it)', async () => {
    ollama.state = ollamaState({ status: 'missing', source: null, version: null, offer: { version: '0.40.13', downloadBytes: 1.6e9, installedBytes: 3.4e9, licence: 'MIT', source: 'x', folder: 'y', files: ['z'], freeBytes: 500e9, enoughSpace: true } });
    const o = await service().setup('qwen3:8b');
    expect(ollama.fetched).toBe(1);
    expect(o.setup.status).toBe('ready');
  });

  it('stops when Ollama can’t be fetched or there is no room for it', async () => {
    const offer = { version: '0.40.13', downloadBytes: 1.6e9, installedBytes: 3.4e9, licence: 'MIT', source: 'x', folder: 'y', files: ['z'], freeBytes: 500e9, enoughSpace: true };
    ollama.state = ollamaState({ status: 'missing', offer });
    ollama.fetch = async () => {
      ollama.state = ollamaState({ status: 'error', message: "The downloaded file doesn't match its checksum." });
      return ollama.state;
    };
    const a = await service().setup('qwen3:8b');
    expect(a.setup.message).toBe("Ollama couldn't be set up, so Qwen3 8B wasn't downloaded. The downloaded file doesn't match its checksum.");
    ollama.state = ollamaState({ status: 'missing', offer: { ...offer, enoughSpace: false }, message: "There isn't enough free space to fetch it." });
    const b = await service().setup('qwen3:8b');
    expect(b.setup).toMatchObject({ status: 'failed', message: "There isn't enough free space to fetch it." });
    expect(fake.models.size).toBe(0);
  });

  it('keeps a slow model as the provider, and the words offer the smaller one', async () => {
    await new Promise<void>((r) => fake.server.close(() => r()));
    await startFake({ FAKE_OLLAMA_SLOW: '1' });
    const o = await service().setup('qwen3:8b');
    expect(o.setup).toMatchObject({ status: 'too-slow', fallback: { model: 'qwen3:4b' } });
    expect(providers.get(LOCAL_MODEL_PROVIDER_ID)?.models.light).toBe('insectoids-qwen3-8b');
  });

  it('stores nothing when the model fails its check', async () => {
    await new Promise<void>((r) => fake.server.close(() => r()));
    await startFake({ FAKE_OLLAMA_NO_TOOLS: '1' });
    const s = service();
    const o = await s.setup('qwen3:8b');
    expect(o.setup).toMatchObject({ status: 'failed', fallback: { model: 'qwen3:4b' } });
    expect(providers.all()).toEqual([]);
    expect(s.ready).toBe(false);
    expect(engineChecks).toBe(0);
  });
});

describe('removing a model', () => {
  it('removes the one in use with its copy and its provider', async () => {
    const s = service();
    await s.setup('qwen3:8b');
    engineChecks = 0;
    expect(await s.remove('insectoids-qwen3-8b')).toEqual({ ok: true });
    expect(fake.models.size).toBe(0);
    expect(providers.all()).toEqual([]);
    expect(existsSync(join(dir, 'local-model.json'))).toBe(false);
    expect(engineChecks).toBe(1);
    expect(s.ready).toBe(false);
  });

  it('removes another model alone, and refuses names that are not there or not names', async () => {
    fake.models.set('qwen3:4b', { size: 2.5e9, digest: 'x', capabilities: ['tools'], numCtx: null });
    const s = service();
    await s.setup('qwen3:8b');
    expect(await s.remove('qwen3:4b')).toEqual({ ok: true });
    expect([...fake.models.keys()].sort()).toEqual(['insectoids-qwen3-8b:latest', 'qwen3:8b']);
    expect(providers.get(LOCAL_MODEL_PROVIDER_ID)).toBeDefined();
    expect(await s.remove('flint:40b')).toEqual({ ok: false, error: "flint:40b isn't in Ollama." });
    expect(await s.remove('../../etc/passwd')).toEqual({ ok: false, error: "That isn't a model name." });
  });
});

describe('the provider form', () => {
  it('keeps the local model’s limits and managed mark when it saves without them', async () => {
    await service().setup('qwen3:8b');
    const p = providers.get(LOCAL_MODEL_PROVIDER_ID)!;
    // What the provider form sends: everything but the limits and the managed mark.
    const fromForm = { id: p.id, label: 'My local model', preset: p.preset, baseUrl: p.baseUrl, secretRef: p.secretRef, models: p.models, enabled: p.enabled };
    providers.save(fromForm);
    expect(providers.get(LOCAL_MODEL_PROVIDER_ID)).toMatchObject({ label: 'My local model', managed: 'local-model', limits: { contextLength: 16_384, tools: true } });
  });
});
