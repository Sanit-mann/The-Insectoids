import type { DatabaseSync } from 'node:sqlite';

/**
 * Run outcomes: the Treasurer's memory (Hive 02-D9 P1, Connections 04-D7; Phase 2 A5).
 * One row per agent run: what ran (engine, model tier, model, effort), what it cost, and how it ended.
 * An insect run that finished its card stays `pending` until the Inspector decides; then it becomes pass or fail.
 */
export type OutcomeResult = 'pending' | 'pass' | 'fail' | 'error' | 'limit' | 'auth' | 'stopped';

export interface RunOutcome {
  runId: string;
  goalId: string | null;
  cardId: string | null;
  /** queen, inspector, or the insect's caste. */
  role: string;
  priority: string;
  engine: string;
  tier: string;
  /** The model the engine reported (or the one asked for, if it reported none). */
  model: string;
  /** The effort the hive asked for (engines don't report it). */
  effort: string;
  attempt: number;
  result: OutcomeResult;
  tokensIn: number;
  tokensOut: number;
  tokensCache: number;
  costUsd: number;
  costEstimated: boolean;
  durationMs: number;
  at: number;
  /** The Treasurer's routing rule in plain words (C4); null for older runs. */
  reason?: string | null;
  /**
   * Phase 5 B2: a run the free local model took remembers the paid route it replaced (the engine and model the
   * Treasurer would otherwise have picked), so what it saved can be priced. Null for every other run.
   */
  insteadOf?: { engine: string; model: string } | null;
}

/** A paid model's price per token, learned from its own past runs (what its engine reported, else the estimates). */
export interface TokenPrice {
  usdPerToken: number;
  /** Runs it was learned from. */
  runs: number;
  /** Learned only from the hive's estimates (the engine reported no cost). */
  estimated: boolean;
}

/** One day of spend (C4 Budgets). `day` is the start of that local day (epoch ms). */
export interface DaySum {
  day: number;
  tokens: number;
  costUsd: number;
  runs: number;
}

/** Spend by role over a window (C4 Budgets). passRate counts settled insect runs only; null when none. */
export interface RoleSum {
  role: string;
  runs: number;
  tokens: number;
  costUsd: number;
  passRate: number | null;
}

/** Learning numbers for one way of running a caste's cards (engine × tier × model × effort; the model since Phase 5 B1). */
export interface OutcomeStat {
  role: string;
  engine: string;
  tier: string;
  /** The model that ran (as reported), so a new model starts with a clean record. */
  model: string;
  effort: string;
  successes: number;
  failures: number;
  /** Average cost of a successful run; null until there's a success with a known cost. */
  avgCostPerSuccess: number | null;
}

export interface UsageSum {
  runs: number;
  tokens: number;
  costUsd: number;
  costEstimated: boolean;
}

interface Row {
  run_id: string;
  goal_id: string | null;
  card_id: string | null;
  role: string;
  priority: string;
  engine: string;
  tier: string;
  model: string;
  effort: string;
  attempt: number;
  result: string;
  tokens_in: number;
  tokens_out: number;
  tokens_cache: number;
  cost_usd: number;
  cost_estimated: number;
  duration_ms: number;
  at: number;
  reason: string | null;
  instead_engine?: string | null;
  instead_model?: string | null;
}

const toOutcome = (r: Row): RunOutcome => ({
  reason: r.reason ?? null,
  runId: r.run_id,
  goalId: r.goal_id,
  cardId: r.card_id,
  role: r.role,
  priority: r.priority,
  engine: r.engine,
  tier: r.tier,
  model: r.model,
  effort: r.effort,
  attempt: r.attempt,
  result: r.result as OutcomeResult,
  tokensIn: r.tokens_in,
  tokensOut: r.tokens_out,
  tokensCache: r.tokens_cache,
  costUsd: r.cost_usd,
  costEstimated: r.cost_estimated === 1,
  durationMs: r.duration_ms,
  at: r.at,
  insteadOf: r.instead_engine && r.instead_model ? { engine: r.instead_engine, model: r.instead_model } : null,
});

export class OutcomeStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number,
  ) {}

  /** Record (or replace) one run. `at` defaults to now. */
  record(o: Omit<RunOutcome, 'at'> & { at?: number }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO run_outcomes (run_id, goal_id, card_id, role, priority, engine, tier, model, effort, attempt, result,
           tokens_in, tokens_out, tokens_cache, cost_usd, cost_estimated, duration_ms, at, reason, instead_engine, instead_model)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        o.runId, o.goalId, o.cardId, o.role, o.priority, o.engine, o.tier, o.model, o.effort, o.attempt, o.result,
        Math.round(o.tokensIn), Math.round(o.tokensOut), Math.round(o.tokensCache), o.costUsd, o.costEstimated ? 1 : 0,
        Math.round(o.durationMs), o.at ?? this.now(), o.reason ?? null, o.insteadOf?.engine ?? null, o.insteadOf?.model ?? null,
      );
  }

  get(runId: string): RunOutcome | undefined {
    const r = this.db.prepare('SELECT * FROM run_outcomes WHERE run_id = ?').get(runId) as Row | undefined;
    return r ? toOutcome(r) : undefined;
  }

  /**
   * The Inspector decided a card's attempt: its insect runs that finished (`pending`) become pass or fail.
   * Returns how many runs were settled.
   */
  settle(cardId: string, attempt: number, verdict: 'pass' | 'fail'): number {
    const r = this.db
      .prepare(`UPDATE run_outcomes SET result = ? WHERE card_id = ? AND attempt = ? AND result = 'pending' AND role NOT IN ('queen', 'inspector')`)
      .run(verdict, cardId, attempt);
    return Number(r.changes);
  }

  /**
   * What worked for a role (an insect caste): successes and failures per engine × tier × effort.
   * Runs that hit a vendor limit, a sign-out or were stopped by the user say nothing about the model, so they
   * don't count; errors (timeouts, crashes, bad output) count as failures.
   */
  stats(role: string): OutcomeStat[] {
    const rows = this.db
      .prepare(
        `SELECT engine, tier, model, effort,
           SUM(CASE WHEN result = 'pass' THEN 1 ELSE 0 END) AS successes,
           SUM(CASE WHEN result IN ('fail', 'error') THEN 1 ELSE 0 END) AS failures,
           AVG(CASE WHEN result = 'pass' AND cost_usd > 0 THEN cost_usd END) AS avg_cost
         FROM run_outcomes WHERE role = ? AND result IN ('pass', 'fail', 'error')
         GROUP BY engine, tier, model, effort`,
      )
      .all(role) as Array<{ engine: string; tier: string; model: string; effort: string; successes: number; failures: number; avg_cost: number | null }>;
    return rows.map((r) => ({
      role,
      engine: r.engine,
      tier: r.tier,
      model: r.model,
      effort: r.effort,
      successes: r.successes,
      failures: r.failures,
      avgCostPerSuccess: r.avg_cost ?? null,
    }));
  }

  /** Runs the free local model took since `since` (epoch ms), with the paid route each replaced (Phase 5 B2). */
  localRuns(since: number): RunOutcome[] {
    const rows = this.db.prepare('SELECT * FROM run_outcomes WHERE instead_engine IS NOT NULL AND at >= ? ORDER BY at').all(since) as unknown as Row[];
    return rows.map(toOutcome);
  }

  /**
   * What a paid model costs per token (input + output + cache writes), learned from its own runs with a cost:
   * the costs its engine reported when there are any, else the hive's estimates. Null when it has none.
   */
  pricePerToken(engine: string, model: string): TokenPrice | null {
    // A route names the model the way the engine is asked for it (Claude Code: "haiku"), while runs record what the
    // engine reported ("claude-haiku-5-5"). So an exact name first, then a short name as a whole part of a reported one.
    const exact = 'model = ?';
    const part = "('-' || model || '-') LIKE ('%-' || ? || '-%')";
    const q = (match: string, estimated: 0 | 1) =>
      this.db
        .prepare(
          `SELECT COUNT(*) AS runs, COALESCE(SUM(cost_usd), 0) AS cost, COALESCE(SUM(tokens_in + tokens_out + tokens_cache), 0) AS tokens
           FROM run_outcomes WHERE engine = ? AND ${match} AND cost_usd > 0 AND cost_estimated = ? AND instead_engine IS NULL`,
        )
        .get(engine, model, estimated) as { runs: number; cost: number; tokens: number };
    const matches = /^[a-z0-9.]+$/i.test(model) ? [exact, part] : [exact];
    for (const match of matches) {
      for (const estimated of [0, 1] as const) {
        const r = q(match, estimated);
        if (r.runs > 0 && r.tokens > 0) return { usdPerToken: r.cost / r.tokens, runs: r.runs, estimated: estimated === 1 };
      }
    }
    return null;
  }

  /** Everything an engine's runs used since `since` (epoch ms): the rolling usage windows (04-D7). */
  usageSince(engine: string, since: number): UsageSum {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS runs, COALESCE(SUM(tokens_in + tokens_out + tokens_cache), 0) AS tokens,
           COALESCE(SUM(cost_usd), 0) AS cost, COALESCE(MAX(cost_estimated), 0) AS est
         FROM run_outcomes WHERE engine = ? AND at >= ?`,
      )
      .get(engine, since) as { runs: number; tokens: number; cost: number; est: number };
    return { runs: r.runs, tokens: r.tokens, costUsd: r.cost, costEstimated: r.est === 1 };
  }

  /** Newest first, for the Budgets screen and tests. */
  recent(limit = 50): RunOutcome[] {
    return (this.db.prepare('SELECT * FROM run_outcomes ORDER BY at DESC, rowid DESC LIMIT ?').all(limit) as unknown as Row[]).map(toOutcome);
  }

  /** Every run of some goals (Budgets: a goal's spend and its most expensive cards). */
  forGoals(goalIds: string[]): RunOutcome[] {
    if (!goalIds.length) return [];
    const marks = goalIds.map(() => '?').join(', ');
    return (this.db.prepare(`SELECT * FROM run_outcomes WHERE goal_id IN (${marks})`).all(...goalIds) as unknown as Row[]).map(toOutcome);
  }

  /**
   * Spend per local day for the last `days` days, oldest first, with empty days filled in (C4 Budgets).
   * `dayStart` maps a time to the start of its local day (injected so tests don't depend on the time zone).
   */
  byDay(days: number, now: number, dayStart: (t: number) => number): DaySum[] {
    const today = dayStart(now);
    const starts: number[] = [];
    for (let i = days - 1; i >= 0; i--) starts.push(dayStart(today - i * 86_400_000 + 3_600_000 * 12));
    const from = starts[0]!;
    const rows = this.db
      .prepare('SELECT at, tokens_in + tokens_out + tokens_cache AS tokens, cost_usd FROM run_outcomes WHERE at >= ?')
      .all(from) as Array<{ at: number; tokens: number; cost_usd: number }>;
    const sums = new Map(starts.map((d) => [d, { day: d, tokens: 0, costUsd: 0, runs: 0 }]));
    for (const r of rows) {
      const s = sums.get(dayStart(r.at));
      if (!s) continue;
      s.tokens += r.tokens;
      s.costUsd += r.cost_usd;
      s.runs += 1;
    }
    return starts.map((d) => sums.get(d)!);
  }

  /** Spend by role since `since`, most expensive first (C4 Budgets). */
  byRole(since: number): RoleSum[] {
    const rows = this.db
      .prepare(
        `SELECT role, COUNT(*) AS runs, COALESCE(SUM(tokens_in + tokens_out + tokens_cache), 0) AS tokens, COALESCE(SUM(cost_usd), 0) AS cost,
           SUM(CASE WHEN result = 'pass' THEN 1 ELSE 0 END) AS passes,
           SUM(CASE WHEN result IN ('pass', 'fail', 'error') THEN 1 ELSE 0 END) AS settled
         FROM run_outcomes WHERE at >= ? GROUP BY role ORDER BY cost DESC, tokens DESC`,
      )
      .all(since) as Array<{ role: string; runs: number; tokens: number; cost: number; passes: number; settled: number }>;
    return rows.map((r) => ({ role: r.role, runs: r.runs, tokens: r.tokens, costUsd: r.cost, passRate: r.settled ? r.passes / r.settled : null }));
  }

  /** Tries and passes per role × engine × tier, over settled runs (the Treasurer's learning, A5). */
  learned(): Array<{ role: string; engine: string; tier: string; tries: number; passes: number }> {
    return this.db
      .prepare(
        `SELECT role, engine, tier, COUNT(*) AS tries, SUM(CASE WHEN result = 'pass' THEN 1 ELSE 0 END) AS passes
         FROM run_outcomes WHERE result IN ('pass', 'fail', 'error') GROUP BY role, engine, tier ORDER BY role, engine, tier`,
      )
      .all() as Array<{ role: string; engine: string; tier: string; tries: number; passes: number }>;
  }
}
