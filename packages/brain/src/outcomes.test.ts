import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Brain, type RunOutcome, openBrain } from './index';

let brain: Brain;
let clock: number;

beforeEach(() => {
  clock = 100_000_000;
  brain = openBrain(':memory:', { now: () => clock });
});
afterEach(() => brain.close());

const run = (o: Partial<RunOutcome> & { runId: string }): Omit<RunOutcome, 'at'> => ({
  goalId: 'G1',
  cardId: 'G1.C-01',
  role: 'coder',
  priority: 'normal',
  engine: 'claude',
  tier: 'standard',
  model: 'claude-sonnet',
  effort: 'medium',
  attempt: 0,
  result: 'pending',
  tokensIn: 100,
  tokensOut: 50,
  tokensCache: 10,
  costUsd: 0.1,
  costEstimated: false,
  durationMs: 2000,
  ...o,
});

describe('run outcomes (the Treasurer\'s memory, Phase 2 A5)', () => {
  it('records, reads back and replaces a run', () => {
    brain.outcomes.record(run({ runId: 'r1' }));
    expect(brain.outcomes.get('r1')).toMatchObject({ engine: 'claude', tier: 'standard', result: 'pending', at: 100_000_000, costEstimated: false });
    brain.outcomes.record(run({ runId: 'r1', result: 'error' }));
    expect(brain.outcomes.get('r1')?.result).toBe('error');
    expect(brain.outcomes.recent()).toHaveLength(1);
  });

  it('settles a card attempt\'s finished insect runs when the Inspector decides', () => {
    brain.outcomes.record(run({ runId: 'r1' }));
    brain.outcomes.record(run({ runId: 'r2', attempt: 1 }));
    brain.outcomes.record(run({ runId: 'r3', role: 'inspector' }));
    brain.outcomes.record(run({ runId: 'r4', result: 'limit' }));
    expect(brain.outcomes.settle('G1.C-01', 0, 'pass')).toBe(1);
    expect(brain.outcomes.get('r1')?.result).toBe('pass');
    expect(brain.outcomes.get('r2')?.result).toBe('pending');
    expect(brain.outcomes.get('r3')?.result).toBe('pending');
    expect(brain.outcomes.get('r4')?.result).toBe('limit');
  });

  it('learning stats count passes, and fails plus errors, never limits, sign-outs or stops', () => {
    for (let i = 0; i < 4; i++) brain.outcomes.record(run({ runId: `p${i}`, result: 'pass', costUsd: 0.1 + i * 0.1 }));
    brain.outcomes.record(run({ runId: 'f', result: 'fail' }));
    brain.outcomes.record(run({ runId: 'e', result: 'error' }));
    brain.outcomes.record(run({ runId: 'l', result: 'limit' }));
    brain.outcomes.record(run({ runId: 'a', result: 'auth' }));
    brain.outcomes.record(run({ runId: 's', result: 'stopped' }));
    brain.outcomes.record(run({ runId: 'o', role: 'tester', result: 'pass' }));
    const [stat, ...rest] = brain.outcomes.stats('coder');
    expect(rest).toEqual([]);
    expect(stat).toMatchObject({ engine: 'claude', tier: 'standard', effort: 'medium', successes: 4, failures: 2 });
    expect(stat!.avgCostPerSuccess).toBeCloseTo(0.25);
  });

  it('sums an engine\'s usage over a rolling window', () => {
    brain.outcomes.record(run({ runId: 'old', at: clock - 6 * 3600_000 }));
    brain.outcomes.record(run({ runId: 'new1' }));
    brain.outcomes.record(run({ runId: 'new2', costUsd: 0.4, costEstimated: true }));
    brain.outcomes.record(run({ runId: 'other', engine: 'opencode' }));
    expect(brain.outcomes.usageSince('claude', clock - 5 * 3600_000)).toEqual({ runs: 2, tokens: 320, costUsd: 0.5, costEstimated: true });
    expect(brain.outcomes.usageSince('claude', 0).runs).toBe(3);
    expect(brain.outcomes.usageSince('gemini', 0)).toEqual({ runs: 0, tokens: 0, costUsd: 0, costEstimated: false });
  });
});

describe('releasing a card without using an attempt', () => {
  it('puts the card back on the board with its attempts unchanged, for its holder only', () => {
    brain.goals.create({ id: 'G1', title: 'g', text: 'g', shelf: 's' });
    brain.taskboard.post({ id: 'G1.C-01', goalId: 'G1', wave: 1, title: 'Card', brief: 'b', caste: 'coder', priority: 'normal', acceptance: ['ok'], dependsOn: [] });
    brain.taskboard.claim('G1.C-01', { agentId: 'Ant-01', caste: 'coder', leaseMs: 60_000 });
    brain.taskboard.start('G1.C-01', 'Ant-01');
    expect(() => brain.taskboard.release('G1.C-01', 'Ant-02', 'x')).toThrow();
    const c = brain.taskboard.release('G1.C-01', 'Ant-01', 'Claude Code hit its usage limit');
    expect(c).toMatchObject({ status: 'open', attempts: 0 });
    expect(c.claimedBy).toBeUndefined();
    expect(brain.taskboard.events('G1.C-01').at(-1)).toMatchObject({ from: 'in_progress', to: 'open', note: 'Claude Code hit its usage limit' });
  });
});

describe('Budgets numbers (Phase 2 C4)', () => {
  const DAY = 86_400_000;
  const dayStart = (t: number): number => t - (t % DAY);

  it('keeps the routing rule in plain words; older runs have none', () => {
    brain.outcomes.record({ ...run({ runId: 'r1' }), reason: 'rule: retry 1, so more effort or a stronger model' });
    brain.outcomes.record(run({ runId: 'r2' }));
    expect(brain.outcomes.get('r1')?.reason).toBe('rule: retry 1, so more effort or a stronger model');
    expect(brain.outcomes.get('r2')?.reason).toBeNull();
  });

  it('sums spend per day, oldest first, with empty days filled in', () => {
    clock = 10 * DAY + 5_000;
    brain.outcomes.record({ ...run({ runId: 'today', costUsd: 0.2 }), at: clock });
    brain.outcomes.record({ ...run({ runId: 'twoago', costUsd: 0.3 }), at: 8 * DAY + 100 });
    brain.outcomes.record({ ...run({ runId: 'old' }), at: DAY });
    const days = brain.outcomes.byDay(3, clock, dayStart);
    expect(days.map((d) => d.day)).toEqual([8 * DAY, 9 * DAY, 10 * DAY]);
    expect(days.map((d) => d.runs)).toEqual([1, 0, 1]);
    expect(days[0]).toMatchObject({ tokens: 160, costUsd: 0.3 });
    expect(days[2]!.costUsd).toBeCloseTo(0.2);
  });

  it('spend by role with a pass rate over settled runs only', () => {
    brain.outcomes.record(run({ runId: 'a', role: 'coder', result: 'pass', costUsd: 0.5 }));
    brain.outcomes.record(run({ runId: 'b', role: 'coder', result: 'fail', costUsd: 0.25 }));
    brain.outcomes.record(run({ runId: 'c', role: 'coder', result: 'pending', costUsd: 0.25 }));
    brain.outcomes.record(run({ runId: 'q', role: 'queen', result: 'limit', costUsd: 0.1 }));
    const roles = brain.outcomes.byRole(0);
    expect(roles[0]).toMatchObject({ role: 'coder', runs: 3, costUsd: 1, passRate: 0.5 });
    expect(roles[1]).toMatchObject({ role: 'queen', runs: 1, passRate: null });
  });

  it('what the Treasurer learned: tries and passes per role, engine and tier; a goal\'s runs', () => {
    brain.outcomes.record(run({ runId: 'a', result: 'pass' }));
    brain.outcomes.record(run({ runId: 'b', result: 'error' }));
    brain.outcomes.record(run({ runId: 'c', result: 'stopped' }));
    brain.outcomes.record(run({ runId: 'd', goalId: 'G2', result: 'pass', tier: 'strongest' }));
    expect(brain.outcomes.learned()).toEqual([
      { role: 'coder', engine: 'claude', tier: 'standard', tries: 2, passes: 1 },
      { role: 'coder', engine: 'claude', tier: 'strongest', tries: 1, passes: 1 },
    ]);
    expect(brain.outcomes.forGoals(['G2']).map((o) => o.runId)).toEqual(['d']);
    expect(brain.outcomes.forGoals([])).toEqual([]);
  });
});

describe('what the local model saved (Phase 5 B2)', () => {
  it('remembers the paid route a local run replaced; other runs have none', () => {
    brain.outcomes.record(run({ runId: 'G1:local-1', engine: 'local', model: 'insectoids-qwen3-8b', costUsd: 0, insteadOf: { engine: 'claude', model: 'claude-sonnet' } }));
    brain.outcomes.record(run({ runId: 'G1:paid-1' }));
    expect(brain.outcomes.get('G1:local-1')?.insteadOf).toEqual({ engine: 'claude', model: 'claude-sonnet' });
    expect(brain.outcomes.get('G1:paid-1')?.insteadOf).toBeNull();
    expect(brain.outcomes.localRuns(0).map((r) => r.runId)).toEqual(['G1:local-1']);
    expect(brain.outcomes.localRuns(clock + 1)).toEqual([]);
  });

  it('learns a paid model’s price per token from its reported costs, else its estimates, never from local runs', () => {
    expect(brain.outcomes.pricePerToken('claude', 'claude-sonnet')).toBeNull();
    // 160 tokens each (100 in + 50 out + 10 cache).
    brain.outcomes.record(run({ runId: 'r1', costUsd: 0.16, costEstimated: true }));
    expect(brain.outcomes.pricePerToken('claude', 'claude-sonnet')).toEqual({ usdPerToken: 0.001, runs: 1, estimated: true });
    brain.outcomes.record(run({ runId: 'r2', costUsd: 0.32 }));
    brain.outcomes.record(run({ runId: 'r3', costUsd: 0.64 }));
    expect(brain.outcomes.pricePerToken('claude', 'claude-sonnet')).toEqual({ usdPerToken: 0.003, runs: 2, estimated: false });
    // Another model's runs, free runs, and local runs say nothing about this price.
    brain.outcomes.record(run({ runId: 'r4', model: 'claude-opus', costUsd: 9 }));
    brain.outcomes.record(run({ runId: 'r5', costUsd: 0 }));
    brain.outcomes.record(run({ runId: 'r6', costUsd: 5, insteadOf: { engine: 'claude', model: 'claude-sonnet' } }));
    expect(brain.outcomes.pricePerToken('claude', 'claude-sonnet')?.usdPerToken).toBeCloseTo(0.003);
  });

  it('finds the price for a short model name (how routes ask Claude Code) in the full names runs report', () => {
    // Found in the Phase 5 demo: the route said "haiku", the runs said "claude-haiku-5-5".
    brain.outcomes.record(run({ runId: 'h1', model: 'claude-haiku-5-5', costUsd: 0.016 }));
    brain.outcomes.record(run({ runId: 's1', model: 'claude-sonnet-5-5', costUsd: 0.32 }));
    expect(brain.outcomes.pricePerToken('claude', 'haiku')).toEqual({ usdPerToken: 0.0001, runs: 1, estimated: false });
    expect(brain.outcomes.pricePerToken('claude', 'sonnet')?.usdPerToken).toBeCloseTo(0.002);
    // A whole part only: "son" is not "sonnet", and another engine's runs don't count.
    expect(brain.outcomes.pricePerToken('claude', 'son')).toBeNull();
    expect(brain.outcomes.pricePerToken('copilot', 'haiku')).toBeNull();
  });
});

describe('migration v17 (Phase 5 B2)', () => {
  it('a v16 Brain gets the paid-route columns; its runs keep everything and replaced nothing', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { DatabaseSync } = await import('node:sqlite');
    const dir = mkdtempSync(join(tmpdir(), 'insectoids-v17-'));
    try {
      const file = join(dir, 'old.db');
      const old = openBrain(file);
      old.outcomes.record(run({ runId: 'G1:old', costUsd: 0.2 }));
      old.close();
      const raw = new DatabaseSync(file);
      raw.exec('ALTER TABLE run_outcomes DROP COLUMN instead_engine; ALTER TABLE run_outcomes DROP COLUMN instead_model; PRAGMA user_version = 16;');
      raw.close();
      const b = openBrain(file);
      try {
        expect(b.outcomes.get('G1:old')).toMatchObject({ costUsd: 0.2, insteadOf: null });
        expect(b.outcomes.localRuns(0)).toEqual([]);
      } finally {
        b.close();
      }
      const db = new DatabaseSync(file);
      expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(17);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
