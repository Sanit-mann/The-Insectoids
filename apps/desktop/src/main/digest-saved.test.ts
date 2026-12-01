import { type Brain, type RunOutcome, openBrain } from '@insectoids/brain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { savedLine } from '../brain-host/digest';

/** The digest's line about the local model (Phase 5 B2): only this period's local runs, priced at the route they replaced. */
let brain: Brain;
beforeEach(() => {
  brain = openBrain(':memory:', { now: () => 1_000 });
});
afterEach(() => brain.close());

const run = (o: Partial<RunOutcome> & { runId: string; at: number }): RunOutcome => ({
  goalId: 'G1',
  cardId: null,
  role: 'documenter',
  priority: 'low',
  engine: 'local',
  tier: 'light',
  model: 'insectoids-qwen3-8b',
  effort: 'medium',
  attempt: 0,
  result: 'pass',
  tokensIn: 30_000,
  tokensOut: 0,
  tokensCache: 0,
  costUsd: 0,
  costEstimated: false,
  durationMs: 1,
  insteadOf: { engine: 'claude', model: 'sonnet' },
  ...o,
});

describe('the digest’s local model line (Phase 5 B2)', () => {
  it('counts only this period’s local runs, priced at the paid route, as an estimate', () => {
    // sonnet's price: $0.30 for 100,000 tokens.
    brain.outcomes.record(run({ runId: 'paid', at: 10, engine: 'claude', model: 'sonnet', tokensIn: 100_000, costUsd: 0.3, insteadOf: null }));
    brain.outcomes.record(run({ runId: 'before', at: 50 }));
    brain.outcomes.record(run({ runId: 'l1', at: 200 }));
    brain.outcomes.record(run({ runId: 'l2', at: 300 }));
    brain.outcomes.record(run({ runId: 'after', at: 9_999 }));
    expect(savedLine(brain, 100, 1_000)).toBe("Your local model did 2 runs, about 60K tokens; on the paid route they'd have cost about $0.18 (estimate).");
  });

  it('is null when the local model did nothing in the period', () => {
    brain.outcomes.record(run({ runId: 'old', at: 5 }));
    expect(savedLine(brain, 100, 1_000)).toBeNull();
  });
});
