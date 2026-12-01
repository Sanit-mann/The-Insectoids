import { describe, expect, it } from 'vitest';
import { commandAdapter } from '../command/adapter';
import { fakeCommandPreset } from '../command/fake-preset';
import { FakeEngine } from '../hive/engine';
import { type EngineCandidate, pickEngine, routeCard } from '../hive/router';
import { claudeAdapter, fakeAdapter, plannedAdapters } from './adapters';
import { type EngineAdapter, type EngineDetection, EngineRegistry } from './registry';

const reply = () => ({ text: 'STATUS: DONE' });

/** A runnable adapter with a scripted detection. */
function adapter(id: EngineAdapter['id'], detection: EngineDetection, o: { guard?: EngineAdapter['capabilities']['guard']; engine?: FakeEngine } = {}): EngineAdapter {
  const engine = o.engine ?? new FakeEngine(reply);
  return {
    id,
    name: `${id} engine`,
    vendor: 'test',
    capabilities: { guard: o.guard === undefined ? 'hook' : o.guard, mcp: true, effort: ['low', 'medium', 'high', 'max'], reportsCost: true },
    models: { strongest: `${id}-big`, standard: `${id}-mid`, light: `${id}-small` },
    availableIn: null,
    install: null,
    signIn: null,
    privacyNote: null,
    detect: async () => detection,
    create: () => engine,
  };
}
const ready: EngineDetection = { state: 'ready', version: '1.0.0', message: 'ready' };
const signedOut: EngineDetection = { state: 'signed-out', version: '1.0.0', message: 'signed out' };

describe('engine registry (Connections 04-D2, Phase 2 A1)', () => {
  it('keeps the user\'s order, with unknown ids ignored and the rest appended', () => {
    const r = new EngineRegistry([adapter('claude', ready), adapter('gemini', ready), ...plannedAdapters(), adapter('opencode', ready)]);
    expect(r.order).toEqual(['claude', 'gemini', 'codex', 'opencode']);
    r.setOrder(['opencode', 'gemini', 'fake', 'gemini']);
    expect(r.order).toEqual(['opencode', 'gemini', 'claude', 'codex']);
  });

  it('restores saved preferences', () => {
    const r = new EngineRegistry([adapter('claude', ready), adapter('gemini', ready)], { order: ['gemini', 'claude'], disabled: ['claude'] });
    expect(r.order).toEqual(['gemini', 'claude']);
    expect(r.isEnabled('claude')).toBe(false);
    expect(r.prefs()).toEqual({ order: ['gemini', 'claude'], disabled: ['claude'] });
  });

  it('an engine that starts off stays off until switched on, and being on is remembered (Phase 4 B2)', () => {
    const copilot = { ...adapter('copilot', ready), startsOff: true };
    const r = new EngineRegistry([adapter('claude', ready), copilot]);
    expect(r.isEnabled('copilot')).toBe(false);
    expect(r.prefs()).toEqual({ order: ['claude', 'copilot'], disabled: ['copilot'] });
    r.setEnabled('copilot', true);
    expect(r.prefs()).toEqual({ order: ['claude', 'copilot'], disabled: [], enabled: ['copilot'] });
    expect(new EngineRegistry([adapter('claude', ready), copilot], r.prefs()).isEnabled('copilot')).toBe(true);
    // Saved before Copilot existed: still off.
    expect(new EngineRegistry([adapter('claude', ready), copilot], { order: ['claude'], disabled: [] }).isEnabled('copilot')).toBe(false);
  });

  it('shows "checking" before the first detection and "unsupported" for engines without an adapter', async () => {
    const r = new EngineRegistry([adapter('claude', ready), ...plannedAdapters()]);
    // OpenCode has a real adapter since A4; Codex is the one engine still waiting for its adapter.
    expect(r.cards().map((c) => [c.id, c.state])).toEqual([['claude', 'checking'], ['codex', 'unsupported']]);
    await r.detectAll();
    const cards = r.cards();
    expect(cards[0]).toMatchObject({ id: 'claude', state: 'ready', version: '1.0.0', enabled: true });
    expect(cards[1]).toMatchObject({ id: 'codex', state: 'unsupported' });
    expect(cards[1]!.install?.command).toBe('npm install -g @openai/codex');
  });

  it('a detection that throws becomes "missing" with the reason', async () => {
    const broken: EngineAdapter = { ...adapter('claude', ready), detect: () => Promise.reject(new Error('spawn failed')) };
    const r = new EngineRegistry([broken]);
    await r.detectAll();
    expect(r.cards()[0]).toMatchObject({ state: 'missing', message: expect.stringMatching(/spawn failed/) });
  });

  it('the default engine is the first enabled, ready one', async () => {
    const r = new EngineRegistry([adapter('claude', signedOut), adapter('gemini', ready), adapter('codex', ready)]);
    expect(r.defaultEngine()).toBeNull();
    await r.detectAll();
    expect(r.defaultEngine()?.id).toBe('gemini');
    r.setEnabled('gemini', false);
    expect(r.defaultEngine()?.id).toBe('codex');
    expect(r.anyEnabledNotReady).toBe(true);
  });

  it('routes with the picked engine\'s model tiers', async () => {
    const r = new EngineRegistry([adapter('claude', signedOut), adapter('gemini', ready)]);
    await r.detectAll();
    expect(r.route({ role: 'coder', priority: 'normal', attempts: 0 }, routeCard)).toMatchObject({ engine: 'gemini', model: 'gemini-mid', effort: 'medium' });
  });

  it('with no engine able to run, the route still names one and the run fails as not ready', async () => {
    const r = new EngineRegistry([adapter('claude', signedOut)]);
    await r.detectAll();
    const route = r.route({ role: 'coder', priority: 'normal', attempts: 0 }, routeCard);
    expect(route.engine).toBe('claude');
    const res = await r.engine().run({ role: 'coder', agentId: 'Ant-1', cwd: '.', system: '', task: '', route, guard: {} as never }).done;
    expect(res).toMatchObject({ ok: false, error: 'auth', stderrTail: 'claude engine is not ready.' });
  });

  it('dispatches each run to the engine its route names, never to a switched-off one', async () => {
    const a = new FakeEngine(reply);
    const b = new FakeEngine(reply);
    const r = new EngineRegistry([adapter('claude', ready, { engine: a }), adapter('gemini', ready, { engine: b })]);
    await r.detectAll();
    const req = (engine: 'claude' | 'gemini') => ({ role: 'coder' as const, agentId: 'Ant-1', cwd: '.', system: '', task: '', route: { ...routeCard({ role: 'coder', priority: 'normal', attempts: 0 }, { strongest: 'x', standard: 'y', light: 'z' }), engine }, guard: {} as never });
    await r.engine().run(req('gemini')).done;
    expect([a.calls.length, b.calls.length]).toEqual([0, 1]);
    r.setEnabled('gemini', false);
    expect(await r.engine().run(req('gemini')).done).toMatchObject({ ok: false, stderrTail: 'gemini engine is switched off.' });
    expect(b.calls.length).toBe(1);
  });

  it('names each engine for the hive, so a signed-out pause names the right one', () => {
    const r = new EngineRegistry([adapter('claude', ready), adapter('gemini', ready)]);
    const engine = r.engine();
    expect(engine.name?.('gemini')).toBe('gemini engine');
    expect(engine.name?.('copilot')).toBeUndefined();
  });

  it('cards carry the subscription capability from the adapter (no list of ids)', () => {
    const plan = { ...adapter('copilot', ready), capabilities: { ...adapter('copilot', ready).capabilities, subscription: true } };
    const claude = claudeAdapter({ hook: { command: 'node', args: [] }, promptDir: '.', detect: async () => ({ status: 'missing' }) });
    const r = new EngineRegistry([plan, adapter('opencode', ready), claude, ...plannedAdapters()]);
    expect(r.cards().map((c) => [c.id, c.subscription])).toEqual([['copilot', true], ['opencode', false], ['claude', true], ['codex', true]]);
  });

  it('a command preset says whether it is a subscription, guarded or listed only', () => {
    const o = { hiveTools: null, runtime: { command: 'node' }, runBase: '.' };
    expect(commandAdapter(fakeCommandPreset({ subscription: true }), o).capabilities.subscription).toBe(true);
    expect(commandAdapter(fakeCommandPreset(), o).capabilities.subscription).toBe(false);
    // An unguarded preset is listed only, and still says how it is paid for.
    const unguarded = commandAdapter(fakeCommandPreset({ subscription: true, guard: null }), o);
    expect(unguarded.detect).toBeUndefined();
    expect(unguarded.capabilities.subscription).toBe(true);
  });

  it('a scripted engine is ready at once and never needs a sign-in', async () => {
    const r = new EngineRegistry([fakeAdapter(new FakeEngine(reply))]);
    await r.detectAll();
    expect(r.cards()[0]).toMatchObject({ id: 'fake', state: 'fake', enabled: true });
    expect(r.defaultEngine()?.id).toBe('fake');
  });

  it('the Claude adapter reports missing, outdated, signed out and ready in plain words', async () => {
    const make = (install: Parameters<typeof claudeAdapter>[0]['detect'], loggedIn = true) =>
      claudeAdapter({ hook: { command: 'node', args: [] }, promptDir: '.', detect: install!, auth: async () => ({ loggedIn }) });
    expect(await make(async () => ({ status: 'missing' })).detect!()).toMatchObject({ state: 'missing' });
    expect(await make(async () => ({ status: 'outdated', command: 'claude', version: '2.0.0', minimum: '2.1.295' })).detect!()).toMatchObject({ state: 'outdated', message: expect.stringMatching(/claude update/) });
    expect(await make(async () => ({ status: 'installed', command: 'claude', version: '2.1.322' }), false).detect!()).toMatchObject({ state: 'signed-out', message: expect.stringMatching(/claude auth login/) });
    const good = make(async () => ({ status: 'installed', command: 'claude', version: '2.1.322' }));
    expect(await good.detect!()).toMatchObject({ state: 'ready', version: '2.1.322' });
    expect(good.create!()).toBe(good.create!());
  });
});

describe('which engine runs what (pickEngine)', () => {
  const c = (id: EngineCandidate['id'], over: Partial<EngineCandidate> = {}): EngineCandidate => ({ id, enabled: true, ready: true, guard: 'hook', ...over });

  it('takes the first enabled, ready, guarded engine in the user\'s order', () => {
    expect(pickEngine('coder', [c('claude'), c('gemini')])).toBe('claude');
    expect(pickEngine('coder', [c('claude', { enabled: false }), c('gemini')])).toBe('gemini');
    expect(pickEngine('coder', [c('claude', { ready: false }), c('gemini')])).toBe('gemini');
  });

  it('never an engine without a guard', () => {
    expect(pickEngine('coder', [c('gemini', { guard: null })])).toBeNull();
  });

  it('a read-only engine only takes work that changes nothing', () => {
    const list = [c('gemini', { guard: 'read-only' })];
    expect(pickEngine('coder', list)).toBeNull();
    expect(pickEngine('tester', list)).toBeNull();
    expect(pickEngine('inspector', list)).toBeNull();
    expect(pickEngine('reviewer', list)).toBe('gemini');
    expect(pickEngine('queen', list)).toBe('gemini');
    expect(pickEngine('coder', [...list, c('claude')])).toBe('claude');
  });

  it('none qualifying gives null', () => {
    expect(pickEngine('coder', [])).toBeNull();
  });
});

describe('the local model in the registry (Phase 5 B1: which work goes local)', () => {
  /** The local model as the registry sees it: free, all tiers on the app's copy, with the table's tier. */
  function localAdapter(tier: 'light' | 'standard'): EngineAdapter {
    const a = adapter('local', ready, { guard: 'policy-and-tools' });
    return { ...a, name: 'Local model', capabilities: { ...a.capabilities, effort: null, free: true, freeTier: tier }, models: { strongest: 'insectoids-flint-40b', standard: 'insectoids-flint-40b', light: 'insectoids-flint-40b' } };
  }
  const make = async (tier: 'light' | 'standard', stats: Parameters<EngineRegistry['setLearning']>[0] = null): Promise<EngineRegistry> => {
    // The user put the local model first; it still only gets what its tier allows.
    const r = new EngineRegistry([localAdapter(tier), adapter('claude', ready)]);
    await r.detectAll();
    r.setLearning(stats);
    return r;
  };
  const stat = (model: string, successes: number, failures: number) => ({ role: 'tester', engine: 'local', tier: 'standard', model, effort: 'medium', successes, failures, avgCostPerSuccess: null });

  it('routes by tier: light work local; a standard-tier model also first-try documentation and test cards', async () => {
    const light = await make('light');
    expect(light.route({ role: 'documenter', priority: 'low', attempts: 0 }, routeCard)).toMatchObject({ engine: 'local', reason: expect.stringMatching(/^rule: light work goes to the free model on this computer \(Local model\)/) });
    expect(light.route({ role: 'tester', priority: 'normal', attempts: 0 }, routeCard).engine).toBe('claude');
    const standard = await make('standard');
    expect(standard.route({ role: 'tester', priority: 'normal', attempts: 0 }, routeCard)).toMatchObject({
      engine: 'local',
      tier: 'standard',
      model: 'insectoids-flint-40b',
      reason: expect.stringMatching(/^rule: the local model takes first-try documentation and test cards \(its tier is standard\)/),
    });
    expect(standard.route({ role: 'coder', priority: 'normal', attempts: 0 }, routeCard).engine).toBe('claude');
  });

  it('a local route names the paid route it replaced, to price what it saved (Phase 5 B2)', async () => {
    const r = await make('standard');
    expect(r.route({ role: 'documenter', priority: 'low', attempts: 0 }, routeCard).insteadOf).toEqual({ engine: 'claude', model: 'claude-small' });
    expect(r.route({ role: 'tester', priority: 'normal', attempts: 0 }, routeCard).insteadOf).toEqual({ engine: 'claude', model: 'claude-mid' });
    // Paid routes replace nothing.
    expect(r.route({ role: 'coder', priority: 'normal', attempts: 0 }, routeCard).insteadOf).toBeUndefined();
    // With no paid engine ready there is nothing to measure against.
    const alone = new EngineRegistry([localAdapter('light'), adapter('claude', signedOut)]);
    await alone.detectAll();
    expect(alone.route({ role: 'documenter', priority: 'low', attempts: 0 }, routeCard)).toMatchObject({ engine: 'local' });
    expect(alone.route({ role: 'documenter', priority: 'low', attempts: 0 }, routeCard).insteadOf).toBeUndefined();
  });

  it('the Queen, the Inspector and retries stay on the paid engine, even with the local model first', async () => {
    const r = await make('standard');
    expect(r.route({ role: 'queen', priority: 'normal', attempts: 0 }, routeCard).engine).toBe('claude');
    expect(r.route({ role: 'inspector', priority: 'low', attempts: 0 }, routeCard).engine).toBe('claude');
    expect(r.route({ role: 'documenter', priority: 'low', attempts: 1 }, routeCard).engine).toBe('claude');
    expect(r.route({ role: 'tester', priority: 'normal', attempts: 2 }, routeCard).engine).toBe('claude');
  });

  it('learning moves work away after failures, per model: a new model starts fresh', async () => {
    const weak = await make('standard', { stats: () => [stat('insectoids-flint-40b', 2, 5)], rng: () => 0.5 });
    expect(weak.route({ role: 'tester', priority: 'normal', attempts: 0 }, routeCard)).toMatchObject({
      engine: 'claude',
      reason: expect.stringMatching(/^learned: Local model passed 2\/7 tester cards, so they go to a paid engine; rule: normal priority card/),
    });
    // The same record from an earlier local model doesn't count against this one.
    const fresh = await make('standard', { stats: () => [stat('insectoids-qwen3-8b', 2, 5)], rng: () => 0.5 });
    expect(fresh.route({ role: 'tester', priority: 'normal', attempts: 0 }, routeCard).engine).toBe('local');
  });

  it('stands in for everything when no paid engine can run, and says so', async () => {
    const r = new EngineRegistry([localAdapter('light'), adapter('claude', signedOut)]);
    await r.detectAll();
    expect(r.route({ role: 'coder', priority: 'high', attempts: 0 }, routeCard)).toMatchObject({ engine: 'local', reason: expect.stringMatching(/^fallback: no paid engine can run now, so the local model stands in/) });
  });
});
