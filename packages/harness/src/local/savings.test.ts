import { describe, expect, it } from 'vitest';
import { type Price, type SavingRun, computeSavings, savingsLine } from './savings';

const DAY = 86_400_000;
const dayStart = (t: number): number => Math.floor(t / DAY) * DAY;
const sonnet = { engine: 'claude', model: 'claude-sonnet' };
const haiku = { engine: 'claude', model: 'claude-haiku' };
const prices: Record<string, Price> = { 'claude-sonnet': { usdPerToken: 0.000003, estimated: false }, 'claude-haiku': { usdPerToken: 0.000001, estimated: false } };
const priceOf = (_e: string, m: string): Price | null => prices[m] ?? null;
const r = (goalId: string | null, at: number, tokens: number, insteadOf = sonnet): SavingRun => ({ goalId, at, tokens, insteadOf });

describe('what the local model saved (Phase 5 B2)', () => {
  it('prices each run at the paid route it replaced, and sums them', () => {
    const s = computeSavings([r('G1', 1, 100_000), r('G1', 2, 50_000, haiku)], priceOf, dayStart);
    // 100K × $3 per million + 50K × $1 per million = $0.30 + $0.05.
    expect(s).toMatchObject({ runs: 2, tokens: 150_000, usd: 0.35, unpricedRuns: 0 });
    expect(s.against).toEqual([
      { engine: 'claude', model: 'claude-sonnet', runs: 1, priced: true },
      { engine: 'claude', model: 'claude-haiku', runs: 1, priced: true },
    ]);
  });

  it('splits per day (oldest first) and per goal (most saved first)', () => {
    const s = computeSavings([r('G1', 5, 10_000), r('G2', DAY + 5, 200_000), r('G2', DAY + 9, 100_000, haiku), r(null, 2 * DAY, 1_000)], priceOf, dayStart);
    expect(s.days).toEqual([
      { day: 0, runs: 1, tokens: 10_000, usd: 0.03, unpricedRuns: 0 },
      { day: DAY, runs: 2, tokens: 300_000, usd: 0.7, unpricedRuns: 0 },
      { day: 2 * DAY, runs: 1, tokens: 1_000, usd: 0.003, unpricedRuns: 0 },
    ]);
    // A run with no goal (Ask the Brain, the Scout) counts in the totals and days, not under a goal.
    expect(s.goals.map((g) => [g.goalId, g.tokens, g.usd])).toEqual([
      ['G2', 300_000, 0.7],
      ['G1', 10_000, 0.03],
    ]);
    expect(s.tokens).toBe(311_000);
  });

  it('counts runs whose paid model has no price in tokens only', () => {
    const unknown = { engine: 'copilot', model: 'auto' };
    const s = computeSavings([r('G1', 1, 100_000), r('G1', 2, 40_000, unknown)], priceOf, dayStart);
    expect(s).toMatchObject({ runs: 2, tokens: 140_000, usd: 0.3, unpricedRuns: 1 });
    expect(computeSavings([r('G1', 2, 40_000, unknown)], priceOf, dayStart)).toMatchObject({ usd: null, unpricedRuns: 1 });
    expect(s.against.find((a) => a.engine === 'copilot')?.priced).toBe(false);
  });

  it('is empty with no local runs, and asks each price once', () => {
    expect(computeSavings([], priceOf, dayStart)).toEqual({ runs: 0, tokens: 0, usd: null, unpricedRuns: 0, days: [], goals: [], against: [] });
    let asked = 0;
    computeSavings([r('G1', 1, 1), r('G1', 2, 1), r('G1', 3, 1)], (e, m) => (asked++, priceOf(e, m)), dayStart);
    expect(asked).toBe(1);
  });

  it('says it in one line, marked as an estimate', () => {
    expect(savingsLine({ runs: 12, tokens: 340_000, usd: 1.2, unpricedRuns: 0 })).toBe(
      "Your local model did 12 runs, about 340K tokens; on the paid route they'd have cost about $1.20 (estimate).",
    );
    expect(savingsLine({ runs: 1, tokens: 900, usd: 0.002, unpricedRuns: 0 })).toBe(
      "Your local model did 1 run, about 900 tokens; on the paid route they'd have cost less than $0.01 (estimate).",
    );
    expect(savingsLine({ runs: 3, tokens: 2_500_000, usd: 4, unpricedRuns: 1 })).toMatch(/about 2\.5M tokens \(1 of them in tokens only\); .*about \$4\.00 \(estimate\)\.$/);
    expect(savingsLine({ runs: 2, tokens: 5_000, usd: null, unpricedRuns: 2 })).toBe("Your local model did 2 runs, about 5K tokens; there's no price for the paid route yet, so the saving is in tokens only.");
    expect(savingsLine({ runs: 0, tokens: 0, usd: null, unpricedRuns: 0 })).toBeNull();
  });
});
