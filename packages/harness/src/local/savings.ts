/**
 * What the local model saved (Phase 5 B2): plain arithmetic, no AI.
 *
 * Each run the Treasurer sent to the free local model remembers the paid route it replaced (engine and model). Its
 * tokens are priced at that model's own price per token, learned from the model's past runs (what its engine
 * reported, else the hive's estimates). Every money figure is an estimate: the paid model would not have used
 * exactly the same tokens. Runs whose paid model has no price yet count in tokens only.
 */

export interface SavingRun {
  goalId: string | null;
  at: number;
  /** Input + output + cache writes, as the local model used them. */
  tokens: number;
  insteadOf: { engine: string; model: string };
}

export interface Price {
  usdPerToken: number;
  /** Learned only from the hive's own estimates. */
  estimated: boolean;
}

export interface SavingTotals {
  runs: number;
  tokens: number;
  /** Money the priced runs saved; null when none of them could be priced. */
  usd: number | null;
  /** Runs counted in tokens only (their paid model has no price yet). */
  unpricedRuns: number;
}

export interface Savings extends SavingTotals {
  /** Per local day (start of the day), oldest first. */
  days: Array<{ day: number } & SavingTotals>;
  /** Per goal, most saved first (by money, then tokens). */
  goals: Array<{ goalId: string } & SavingTotals>;
  /** The paid routes the local runs replaced, most runs first: what the saving is measured against. */
  against: Array<{ engine: string; model: string; runs: number; priced: boolean }>;
}

const empty = (): SavingTotals => ({ runs: 0, tokens: 0, usd: null, unpricedRuns: 0 });

function add(t: SavingTotals, tokens: number, usd: number | null): void {
  t.runs += 1;
  t.tokens += tokens;
  if (usd === null) t.unpricedRuns += 1;
  else t.usd = (t.usd ?? 0) + usd;
}

/** Money is rounded to whole hundredths of a cent, so sums of many tiny runs stay stable. */
const roundUsd = (t: SavingTotals): SavingTotals => ({ ...t, usd: t.usd === null ? null : Math.round(t.usd * 10_000) / 10_000 });

export function computeSavings(runs: readonly SavingRun[], priceOf: (engine: string, model: string) => Price | null, dayStart: (t: number) => number): Savings {
  const total = empty();
  const days = new Map<number, SavingTotals>();
  const goals = new Map<string, SavingTotals>();
  const against = new Map<string, { engine: string; model: string; runs: number; priced: boolean }>();
  const prices = new Map<string, Price | null>();
  for (const r of runs) {
    const key = `${r.insteadOf.engine}\u0000${r.insteadOf.model}`;
    if (!prices.has(key)) prices.set(key, priceOf(r.insteadOf.engine, r.insteadOf.model));
    const price = prices.get(key)!;
    const tokens = Math.max(0, r.tokens);
    const usd = price ? tokens * price.usdPerToken : null;
    add(total, tokens, usd);
    const d = dayStart(r.at);
    if (!days.has(d)) days.set(d, empty());
    add(days.get(d)!, tokens, usd);
    if (r.goalId) {
      if (!goals.has(r.goalId)) goals.set(r.goalId, empty());
      add(goals.get(r.goalId)!, tokens, usd);
    }
    const a = against.get(key) ?? { engine: r.insteadOf.engine, model: r.insteadOf.model, runs: 0, priced: price !== null };
    a.runs += 1;
    against.set(key, a);
  }
  return {
    ...roundUsd(total),
    days: [...days.entries()].sort((a, b) => a[0] - b[0]).map(([day, t]) => ({ day, ...roundUsd(t) })),
    goals: [...goals.entries()]
      .map(([goalId, t]) => ({ goalId, ...roundUsd(t) }))
      .sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0) || b.tokens - a.tokens),
    against: [...against.values()].sort((a, b) => b.runs - a.runs),
  };
}

const money = (usd: number): string => (usd < 0.01 ? 'less than $0.01' : `about $${usd.toFixed(2)}`);
const tokenWords = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${Math.round(n / 1_000)}K` : String(n));

/**
 * One line for the "while you were away" digest and the Budgets figure, e.g.
 * "Your local model did 12 runs, about 340K tokens; on the paid route they'd have cost about $1.20 (estimate)."
 * Null when it did nothing.
 */
export function savingsLine(t: SavingTotals): string | null {
  if (!t.runs) return null;
  const runs = `${t.runs} run${t.runs === 1 ? '' : 's'}`;
  const head = `Your local model did ${runs}, about ${tokenWords(t.tokens)} tokens`;
  if (t.usd === null) return `${head}; there's no price for the paid route yet, so the saving is in tokens only.`;
  const unpriced = t.unpricedRuns ? ` (${t.unpricedRuns} of them in tokens only)` : '';
  return `${head}${unpriced}; on the paid route they'd have cost ${money(t.usd)} (estimate).`;
}
