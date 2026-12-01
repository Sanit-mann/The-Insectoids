import { describe, expect, it } from 'vitest';
import { type EngineCandidate, type FreeRecord, budgetState, freeEngineFor, freeRecordWeak, pickEngine, routeCard, runTokens } from './router';

const models = { strongest: 'opus', standard: 'sonnet', light: 'haiku' };

describe('model + effort router (Hive 02-D9 P1, rule-based first)', () => {
  it('the Queen plans on the strongest model with high effort (02-D6)', () => {
    expect(routeCard({ role: 'queen', priority: 'normal', attempts: 0 }, models)).toMatchObject({ model: 'opus', effort: 'high' });
  });

  it('routine cards get the standard model at medium effort', () => {
    expect(routeCard({ role: 'coder', priority: 'normal', attempts: 0 }, models)).toMatchObject({ model: 'sonnet', effort: 'medium' });
  });

  it('low-priority cards use the light model; critical ones the strongest', () => {
    expect(routeCard({ role: 'tester', priority: 'low', attempts: 0 }, models)).toMatchObject({ model: 'haiku', effort: 'low' });
    expect(routeCard({ role: 'coder', priority: 'critical', attempts: 0 }, models)).toMatchObject({ model: 'opus', effort: 'high' });
  });

  it('a retry gets more effort, then a stronger model', () => {
    expect(routeCard({ role: 'coder', priority: 'normal', attempts: 1 }, models)).toMatchObject({ model: 'sonnet', effort: 'high' });
    expect(routeCard({ role: 'coder', priority: 'normal', attempts: 2 }, models)).toMatchObject({ model: 'opus', effort: 'high' });
    expect(routeCard({ role: 'coder', priority: 'critical', attempts: 3 }, models)).toMatchObject({ model: 'opus', effort: 'max' });
  });

  it('every run has hard limits (Watchdog)', () => {
    const r = routeCard({ role: 'coder', priority: 'normal', attempts: 0 }, models);
    expect(r.maxTurns).toBeGreaterThan(0);
    expect(r.maxBudgetUsd).toBeGreaterThan(0);
    expect(r.timeoutMs).toBeGreaterThan(0);
  });
});

describe('budgets (Treasurer reflex)', () => {
  it('counts the tokens a run really used (cache reads are cheap and not counted)', () => {
    expect(runTokens({ input: 100, output: 50, cacheRead: 100_000, cacheWrite: 2_000 })).toBe(2_150);
  });

  it('is ok, warns at 75%, stops at 100%', () => {
    expect(budgetState(100, 1_000)).toBe('ok');
    expect(budgetState(750, 1_000)).toBe('warn');
    expect(budgetState(1_000, 1_000)).toBe('stop');
    expect(budgetState(5_000, null)).toBe('ok');
  });
});

describe('free model first for light work (02-D9 P1: the cheapest model that can do it)', () => {
  const claude: EngineCandidate = { id: 'claude', enabled: true, ready: true, guard: 'hook' };
  const local: EngineCandidate = { id: 'opencode', enabled: true, ready: true, guard: 'policy-and-tools', free: true };

  it('a low-priority first try goes to the free local engine', () => {
    expect(freeEngineFor({ role: 'documenter', priority: 'low', attempts: 0 }, [claude, local], routeCard)).toBe('opencode');
  });

  it('the Scout surveys on the light model, so it may use the free engine too', () => {
    expect(freeEngineFor({ role: 'scout', priority: 'normal', attempts: 0 }, [claude, local], routeCard)).toBe('opencode');
  });

  it('heavier work, retries, the Queen and the Inspector stay on the user’s engine', () => {
    expect(freeEngineFor({ role: 'coder', priority: 'normal', attempts: 0 }, [claude, local], routeCard)).toBeNull();
    expect(freeEngineFor({ role: 'documenter', priority: 'low', attempts: 1 }, [claude, local], routeCard)).toBeNull();
    expect(freeEngineFor({ role: 'queen', priority: 'low', attempts: 0 }, [claude, local], routeCard)).toBeNull();
    expect(freeEngineFor({ role: 'inspector', priority: 'low', attempts: 0 }, [claude, local], routeCard)).toBeNull();
  });

  it('a standard-tier local model also takes first-try, normal-priority documentation and test cards (Phase 5 B1)', () => {
    const strong: EngineCandidate = { ...local, id: 'local', freeTier: 'standard' };
    for (const role of ['documenter', 'tester'] as const) expect(freeEngineFor({ role, priority: 'normal', attempts: 0 }, [claude, strong], routeCard)).toBe('local');
    // Not code, not high priority, not a retry, never the Queen or the Inspector.
    expect(freeEngineFor({ role: 'coder', priority: 'normal', attempts: 0 }, [claude, strong], routeCard)).toBeNull();
    expect(freeEngineFor({ role: 'tester', priority: 'high', attempts: 0 }, [claude, strong], routeCard)).toBeNull();
    expect(freeEngineFor({ role: 'tester', priority: 'normal', attempts: 1 }, [claude, strong], routeCard)).toBeNull();
    expect(freeEngineFor({ role: 'tester', priority: 'normal', attempts: 0, minTier: 'standard' }, [claude, strong], routeCard)).toBeNull();
    expect(freeEngineFor({ role: 'inspector', priority: 'normal', attempts: 0 }, [claude, strong], routeCard)).toBeNull();
    // A light-tier local model takes light work only.
    expect(freeEngineFor({ role: 'tester', priority: 'normal', attempts: 0 }, [claude, { ...strong, freeTier: 'light' }], routeCard)).toBeNull();
    expect(freeEngineFor({ role: 'tester', priority: 'low', attempts: 0 }, [claude, { ...strong, freeTier: 'light' }], routeCard)).toBe('local');
  });

  it('learning sends a kind of work back to the paid engines once the local model does it badly, per model', () => {
    const low = { role: 'documenter' as const, priority: 'low' as const, attempts: 0 };
    const record = (r: FreeRecord | null) => () => r;
    // Too few runs to judge: it keeps going local.
    expect(freeEngineFor(low, [claude, local], routeCard, record({ successes: 1, failures: 3 }))).toBe('opencode');
    // Enough runs and mostly passing: stays local.
    expect(freeEngineFor(low, [claude, local], routeCard, record({ successes: 9, failures: 1 }))).toBe('opencode');
    // Enough runs and too many failures: back to the user's engine.
    expect(freeEngineFor(low, [claude, local], routeCard, record({ successes: 2, failures: 4 }))).toBeNull();
    expect(freeRecordWeak({ successes: 2, failures: 4 })).toBe(true);
    expect(freeRecordWeak({ successes: 3, failures: 1 })).toBe(false);
    expect(freeRecordWeak(null)).toBe(false);
  });

  it('never a free engine that is off, not ready, exhausted, or read-only for work that changes files', () => {
    const lowCoder = { role: 'coder' as const, priority: 'low' as const, attempts: 0 };
    expect(freeEngineFor(lowCoder, [claude, { ...local, enabled: false }], routeCard)).toBeNull();
    expect(freeEngineFor(lowCoder, [claude, { ...local, ready: false }], routeCard)).toBeNull();
    expect(freeEngineFor(lowCoder, [claude, { ...local, exhausted: true }], routeCard)).toBeNull();
    expect(freeEngineFor(lowCoder, [claude, { ...local, guard: 'read-only' }], routeCard)).toBeNull();
    expect(freeEngineFor(lowCoder, [claude], routeCard)).toBeNull();
  });
});

describe('which engine runs the rest (Phase 5 B1: the Queen and the Inspector stay on paid engines)', () => {
  const claude: EngineCandidate = { id: 'claude', enabled: true, ready: true, guard: 'hook' };
  const local: EngineCandidate = { id: 'local', enabled: true, ready: true, guard: 'policy-and-tools', free: true, freeTier: 'standard' };

  it('a paid engine takes everything the free one may not, even when the free one comes first', () => {
    for (const role of ['queen', 'inspector', 'coder', 'tester'] as const) expect(pickEngine(role, [local, claude])).toBe('claude');
  });

  it('the free engine is the last resort when nothing else can run', () => {
    expect(pickEngine('coder', [local, { ...claude, ready: false }])).toBe('local');
    expect(pickEngine('queen', [local])).toBe('local');
  });
});
