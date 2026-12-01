import { type IncomingMessage, type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { LOCAL_MODELS, type LocalModelEntry } from '@insectoids/harness';
import { type LocalModelState, LocalModelStateSchema, type OllamaState } from '@insectoids/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalModelSetup, explainOllamaError } from './local-model';

const FLINT = LOCAL_MODELS.find((e) => e.id === 'flint:40b')!;
const QWEN8 = LOCAL_MODELS.find((e) => e.id === 'qwen3:8b')!;

/** A fake Ollama HTTP API with the shapes of the real one (0.40.x). */
interface FakeOllama {
  base: string;
  models: Map<string, { digest: string; capabilities: string[]; numCtx?: number }>;
  calls: { method: string; path: string; body: Record<string, unknown> }[];
  /** What a pull does: stream to success, fail with an error line, stop part-way, or hang. */
  pull: 'ok' | 'error' | 'cut' | 'hang';
  pullError: string;
  /** The digest a pulled model gets. */
  pulledDigest: string;
  capabilities: string[];
  /** Speed test: tokens and nanoseconds. */
  evalCount: number;
  evalNs: number;
  promptNs: number;
  /** Tool call reply. */
  toolCall: unknown;
  /** The chat never answers (a model too slow to load). */
  chatHangs: boolean;
  /** /api/ps sizes for the loaded copy. */
  size: number;
  sizeVram: number;
  close(): Promise<void>;
}

const readBody = (req: IncomingMessage): Promise<Record<string, unknown>> =>
  new Promise((resolve) => {
    let s = '';
    req.on('data', (c: Buffer) => (s += c.toString('utf8')));
    req.on('end', () => resolve(s ? (JSON.parse(s) as Record<string, unknown>) : {}));
  });

async function fakeOllama(): Promise<FakeOllama> {
  const f = {
    models: new Map(),
    calls: [],
    pull: 'ok',
    pullError: 'pull model manifest: file does not exist',
    pulledDigest: '9543f736310d1234',
    capabilities: ['completion', 'tools', 'thinking'],
    evalCount: 160,
    evalNs: 5e9,
    promptNs: 5e9,
    toolCall: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'add_numbers', arguments: { a: 17, b: 25 } } }] },
    chatHangs: false,
    size: 21.6e9,
    sizeVram: 5.6e9,
  } as unknown as FakeOllama;
  const loaded = new Set<string>();
  const server: Server = createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      const path = req.url ?? '';
      f.calls.push({ method: req.method ?? '', path, body });
      const json = (code: number, data: unknown): void => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      const name = (n: unknown): string => (String(n).includes(':') ? String(n) : `${String(n)}:latest`);
      if (path === '/api/tags') return json(200, { models: [...f.models].map(([n, m]) => ({ name: n, model: n, digest: m.digest, size: 1 })) });
      if (path === '/api/pull') {
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        const line = (o: unknown): boolean => res.write(`${JSON.stringify(o)}\n`);
        line({ status: 'pulling manifest' });
        if (f.pull === 'error') return res.end(`${JSON.stringify({ error: f.pullError })}\n`);
        if (f.pull === 'hang') return; // never ends
        line({ status: 'pulling aaa', digest: 'sha256:aaa', total: 1000, completed: 0 });
        line({ status: 'pulling aaa', digest: 'sha256:aaa', total: 1000, completed: 600 });
        line({ status: 'pulling bbb', digest: 'sha256:bbb', total: 24, completed: 24 });
        if (f.pull === 'cut') return res.end();
        line({ status: 'pulling aaa', digest: 'sha256:aaa', total: 1000, completed: 1000 });
        line({ status: 'verifying sha256 digest' });
        line({ status: 'writing manifest' });
        f.models.set(name(body['model']), { digest: f.pulledDigest, capabilities: f.capabilities });
        line({ status: 'success' });
        return res.end();
      }
      if (path === '/api/show') {
        const m = f.models.get(name(body['model']));
        return m ? json(200, { capabilities: m.capabilities, details: {} }) : json(404, { error: `model '${String(body['model'])}' not found` });
      }
      if (path === '/api/create') {
        const from = f.models.get(name(body['from']));
        if (!from) return json(404, { error: 'model not found' });
        f.models.set(name(body['model']), { ...from, digest: 'c0ffee000000', numCtx: (body['parameters'] as { num_ctx?: number }).num_ctx! });
        return json(200, { status: 'success' });
      }
      if (path === '/api/chat') {
        if (f.chatHangs) return;
        const model = name(body['model']);
        if (!f.models.has(model)) return json(404, { error: `model '${model}' not found` });
        const first = !loaded.has(model);
        if (body['keep_alive'] === 0) loaded.delete(model);
        else loaded.add(model);
        const timing = { load_duration: first ? 31e9 : 1e7, prompt_eval_count: 1500, prompt_eval_duration: f.promptNs, eval_count: f.evalCount, eval_duration: f.evalNs };
        if (body['tools']) return json(200, { message: f.toolCall, done: true, ...timing });
        return json(200, { message: { role: 'assistant', content: '1 done\n2 done' }, done: true, ...timing });
      }
      if (path === '/api/ps') return json(200, { models: [...loaded].map((n) => ({ name: n, model: n, size: f.size, size_vram: f.sizeVram, context_length: f.models.get(n)?.numCtx })) });
      if (path === '/api/delete') {
        f.models.delete(name(body['model']));
        return json(200, {});
      }
      json(404, { error: 'not found' });
    })();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  f.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  f.close = () =>
    new Promise((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
  return f;
}

const running: OllamaState = {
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
};

let o: FakeOllama;
let states: LocalModelState[];

beforeEach(async () => {
  o = await fakeOllama();
  states = [];
});
afterEach(async () => o.close());

const setup = (over: Partial<ConstructorParameters<typeof LocalModelSetup>[0]> = {}): LocalModelSetup =>
  new LocalModelSetup({
    baseUrl: () => o.base,
    ensureRunning: async () => running,
    fetch: (i, init) => fetch(i, init),
    // Every state must pass the shared contract: the window validates each one it gets.
    onChange: (s) => states.push(LocalModelStateSchema.parse(s)),
    now: () => Date.now(),
    ...over,
  });

const paths = (): string[] => o.calls.map((c) => c.path);
const deleted = (): unknown[] => o.calls.filter((c) => c.path === '/api/delete').map((c) => c.body['model']);

describe('setting up the local model', () => {
  it('pulls with progress, checks tools, makes the copy with its context length, tests speed and a tool call', async () => {
    const s = await setup().setup(FLINT, QWEN8);
    expect(s.status).toBe('ready');
    expect(s.result).toEqual({
      model: 'flint:40b',
      copy: 'insectoids-flint-40b',
      contextLength: 32_768,
      digest: '9543f736310d',
      sameAsChecked: true,
      capabilities: ['completion', 'tools', 'thinking'],
      check: { tokensPerSecond: 32, promptTokensPerSecond: 300, loadSeconds: 31, toolCall: true, memoryBytes: 21.6e9, gpuShare: 0.26 },
    });
    expect(s.message).toBe('flint:40b is ready: about 32 words a second, 26% on the graphics card, and its tool call worked.');
    expect(s.fallback).toBeNull();
    // Progress counts every layer.
    expect(states.filter((x) => x.status === 'pulling' && x.progress).at(-1)?.progress).toEqual({ completed: 1024, total: 1024 });
    expect(paths()).toEqual(['/api/tags', '/api/pull', '/api/tags', '/api/show', '/api/create', '/api/chat', '/api/chat', '/api/ps', '/api/chat']);
    const create = o.calls.find((c) => c.path === '/api/create')!.body;
    expect(create).toEqual({ model: 'insectoids-flint-40b', from: 'flint:40b', parameters: { num_ctx: 32_768 }, stream: false });
    const [warm, speed, tool] = o.calls.filter((c) => c.path === '/api/chat').map((c) => c.body);
    // The model is loaded by a tiny request first; the speed test then reads a different, long prompt.
    expect(warm).toMatchObject({ model: 'insectoids-flint-40b', options: { num_predict: 4 } });
    // The warm-up reads a long prompt too (the first long prompt after a load is slow), but not the same one.
    expect((warm!['messages'] as { content: string }[])[0]!.content.length).toBeGreaterThan(5_000);
    expect((warm!['messages'] as { content: string }[])[0]!.content).not.toBe((speed!['messages'] as { content: string }[])[0]!.content);
    expect(speed).toMatchObject({ model: 'insectoids-flint-40b', stream: false, think: false, options: { temperature: 0 } });
    expect(tool).toMatchObject({ model: 'insectoids-flint-40b', keep_alive: 0, tools: [{ function: { name: 'add_numbers' } }] });
    expect(deleted()).toEqual([]);
  });

  it('does not download a model that is already there, and never removes it', async () => {
    o.models.set('flint:40b', { digest: '9543f736310dffff', capabilities: ['completion'] });
    const s = await setup().setup(FLINT, QWEN8);
    expect(paths()).not.toContain('/api/pull');
    expect(s.status).toBe('failed');
    expect(s.message).toMatch(/can't call tools/);
    expect(deleted()).toEqual([]);
    expect(o.models.has('flint:40b')).toBe(true);
  });

  it('notes a build that is not the one a person checked', async () => {
    o.pulledDigest = '0123456789ab9999';
    const s = await setup().setup(FLINT, QWEN8);
    expect(s.result?.sameAsChecked).toBe(false);
    expect(s.message).toMatch(/isn't the exact build a person checked \(0123456789ab, checked 9543f736310d\)/);
    expect((await setup().setup(LOCAL_MODELS.find((e) => e.id === 'qwen3:4b')!, null)).result?.sameAsChecked).toBeNull();
  });

  it('refuses a model without tools and removes what it pulled and made', async () => {
    o.capabilities = ['completion'];
    const s = await setup().setup(FLINT, QWEN8);
    expect(s).toMatchObject({ status: 'failed', result: null, fallback: { model: 'qwen3:8b' } });
    expect(s.message).toBe("flint:40b can't call tools, which the hive's insects need, so it wasn't set up. Qwen3 8B (5.2 GB) can be tried instead.");
    expect(paths()).not.toContain('/api/create');
    expect(deleted()).toEqual(['flint:40b']);
  });

  it('refuses a wrong tool call and keeps nothing half-done', async () => {
    o.toolCall = { role: 'assistant', content: '42' };
    const s = await setup().setup(FLINT, QWEN8);
    expect(s.status).toBe('failed');
    expect(s.message).toMatch(/didn't pass the tool check: It answered in text/);
    expect(deleted()).toEqual(['insectoids-flint-40b', 'flint:40b']);
    expect([...o.models.keys()]).toEqual([]);
  });

  it('keeps a slow model that works, and offers the next smaller one', async () => {
    o.evalNs = 40e9; // 160 tokens in 40 s = 4 a second
    const s = await setup().setup(FLINT, QWEN8);
    expect(s).toMatchObject({ status: 'too-slow', fallback: { model: 'qwen3:8b', label: 'Qwen3 8B', licence: 'Apache-2.0' } });
    expect(s.result?.check.tokensPerSecond).toBe(4);
    expect(s.message).toBe("flint:40b works, but it's slow here. It writes about 4 words a second on this computer; the hive needs at least 8. Qwen3 8B is smaller and should be quicker.");
    expect(deleted()).toEqual([]);
  });

  it('explains a model that never answers, and removes what it made', async () => {
    o.chatHangs = true;
    const s = await setup({ chatTimeoutMs: 300 }).setup(FLINT, null);
    expect(s.status).toBe('failed');
    expect(s.message).toMatch(/didn't answer within 0 minutes, so it's too slow/);
    expect(deleted()).toEqual(['insectoids-flint-40b', 'flint:40b']);
  });

  it('explains pull errors in words, and removes nothing (Ollama resumes or cleans up)', async () => {
    o.pull = 'error';
    expect((await setup().setup(FLINT, QWEN8)).message).toMatch(/^Ollama's library has no model called flint:40b\./);
    o.pull = 'cut';
    expect((await setup().setup(FLINT, QWEN8)).message).toMatch(/ended before it finished\. Try again: Ollama continues where it stopped/);
    o.pull = 'hang';
    expect((await setup({ pullStallMs: 300 }).setup(FLINT, QWEN8)).message).toMatch(/stopped making progress/);
    expect(deleted()).toEqual([]);
  });

  it('cancels a pull: nothing kept, said in words', async () => {
    o.pull = 'hang';
    const m = setup();
    const p = m.setup(FLINT, QWEN8);
    await new Promise((r) => setTimeout(r, 150));
    m.cancel();
    const s = await p;
    expect(s).toMatchObject({ status: 'cancelled', result: null });
    expect(s.message).toMatch(/was cancelled/);
    expect(deleted()).toEqual([]);
  });

  it('cancels during the test: the copy goes, the finished download stays', async () => {
    o.chatHangs = true;
    const m = setup();
    const p = m.setup(FLINT, QWEN8);
    await new Promise((r) => setTimeout(r, 300));
    m.cancel();
    const s = await p;
    expect(s.status).toBe('cancelled');
    expect(deleted()).toEqual(['insectoids-flint-40b']);
    expect(o.models.has('flint:40b')).toBe(true);
  });

  it('stops when Ollama isn’t running', async () => {
    const s = await setup({ ensureRunning: async () => ({ ...running, status: 'missing', message: "Ollama isn't on this computer." }) }).setup(FLINT, QWEN8);
    expect(s).toMatchObject({ status: 'failed' });
    expect(s.message).toMatch(/^Ollama isn't running, so flint:40b can't be set up\. Ollama isn't on this computer\./);
    expect(o.calls).toHaveLength(0);
  });

  it('says so when Ollama stops answering', async () => {
    const s = await setup({ baseUrl: () => 'http://127.0.0.1:1' }).setup(FLINT, null);
    expect(s.status).toBe('failed');
    expect(s.message).toMatch(/Ollama stopped answering/);
  });

  it('runs one setup at a time', async () => {
    const m = setup();
    const [a, b] = await Promise.all([m.setup(FLINT, null), m.setup(QWEN8 as LocalModelEntry, null)]);
    expect(a).toBe(b);
    expect(o.calls.filter((c) => c.path === '/api/pull')).toHaveLength(1);
  });
});

describe('explainOllamaError', () => {
  it('turns Ollama’s errors into advice', () => {
    expect(explainOllamaError('x:1b', 'write /root/.ollama/models/blobs: no space left on device')).toMatch(/enough free disk space/);
    expect(explainOllamaError('x:1b', 'dial tcp: lookup registry.ollama.ai: no such host')).toMatch(/couldn't reach its library/);
    expect(explainOllamaError('x:1b', 'model requires more system memory (24 GiB) than is available (12 GiB)')).toMatch(/doesn't fit in this computer's memory/);
    expect(explainOllamaError('x:1b', 'something odd')).toBe('Ollama said: something odd');
  });
});
