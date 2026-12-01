import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Brain, openBrain } from '@insectoids/brain';
import { Workspace } from '@insectoids/workspace';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type EngineRequest, FakeEngine, type FakeReply } from './engine';
import { Hive, type HiveEvent } from './hive';
import { Library } from './prompts';
import { routeCard } from './router';

const MODELS = { strongest: 'opus', standard: 'sonnet', light: 'haiku' };
const library = new Library(fileURLToPath(new URL('../../../../library', import.meta.url)));
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

let root: string;
let repo: string;
let brain: Brain;
let ws: Workspace;
let events: HiveEvent[];

const planReply = (waves: Array<Array<Record<string, unknown>>>): FakeReply => ({
  text: `Plan below.\n\`\`\`json\n${JSON.stringify({ summary: 'Test plan', waves: waves.map((cards) => ({ cards })) })}\n\`\`\``,
});
const card = (id: string, caste: 'coder' | 'tester', extra: Record<string, unknown> = {}) => ({
  id, title: `Card ${id}`, brief: `Do ${id}`, caste, acceptance: [`${id} works`], ...extra,
});
const cardOf = (req: EngineRequest): string => /# (?:Verify card|Card) (C-\d+)/.exec(req.task)?.[1] ?? '';

function makeHive(engine: FakeEngine, extra: Partial<ConstructorParameters<typeof Hive>[0]> = {}): Hive {
  return new Hive({
    brain, workspace: ws, engine, library, repoDir: repo, dataDir: join(root, 'data'), shelf: 'site', home: join(root, 'home'),
    models: { strongest: 'opus', standard: 'sonnet', light: 'haiku' }, insectCap: 2, castes: ['coder', 'tester'],
    leaseMs: 60_000, onEvent: (e) => events.push(e), ...extra,
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'insectoids-hive-'));
  repo = join(root, 'project');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test User');
  git(repo, 'config', 'user.email', 'user@example.com');
  writeFileSync(join(repo, 'README.md'), '# Site\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'initial');
  brain = openBrain(':memory:');
  ws = new Workspace({ repoDir: repo, worktreesRoot: join(root, 'worktrees') });
  events = [];
});

afterEach(async () => {
  await ws.dispose();
  brain.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('shutting down while agents run', () => {
  it('settle() stops running agents and waits until their bookkeeping is done', async () => {
    const engine = new FakeEngine((req) => {
      if (req.role === 'queen') return planReply([[card('C-01', 'coder')]]);
      // A slow insect: still running when the hive shuts down.
      return { text: 'Built it.\nSTATUS: DONE', delayMs: 800, effects: (cwd) => writeFileSync(join(cwd, 'slow.js'), 'x\n') };
    });
    const hive = makeHive(engine);
    await hive.submitGoal('Build something slow');
    await hive.tick();
    expect(hive.runningJobs).toBe(1);

    await hive.settle('Closing for the test.');
    // Nothing is still running once settle() returns, so the Brain and the workspace can close safely.
    expect(hive.runningJobs).toBe(0);
    const spentAtClose = brain.goals.list()[0]!.spentTokens;
    brain.close();
    // If any work outlived settle(), it would now write to a closed Brain (an unhandled rejection fails the run).
    await new Promise((r) => setTimeout(r, 1200));
    brain = openBrain(':memory:'); // for afterEach
    expect(spentAtClose).toBeGreaterThanOrEqual(0);
  });
});

describe('one goal, end to end', () => {
  it('plans, builds in worktrees, verifies, and merges into main only after approval', async () => {
    const engine = new FakeEngine((req) => {
      if (req.role === 'queen') return planReply([[card('C-01', 'coder'), card('C-02', 'tester', { dependsOn: ['C-01'] })]]);
      if (req.role === 'inspector') return { text: 'Checked every item.\nVERDICT: PASS' };
      if (cardOf(req) === 'C-01') return { text: 'Built the form.\nSTATUS: DONE', effects: (cwd) => writeFileSync(join(cwd, 'contact.js'), 'export const form = 1;\n') };
      return { text: 'Added tests.\nSTATUS: DONE', effects: (cwd) => writeFileSync(join(cwd, 'contact.test.js'), 'test\n') };
    });
    const hive = makeHive(engine);

    const goal = await hive.submitGoal('Add a contact form with tests');
    expect(goal.status).toBe('running');
    await hive.runUntilIdle();

    expect(engine.calls.map((c) => `${c.role}:${cardOf(c)}`)).toEqual(['queen:', 'coder:C-01', 'inspector:C-01', 'tester:C-02', 'inspector:C-02']);
    expect(existsSync(join(repo, 'contact.js'))).toBe(false);

    const merge = brain.approvals.list({ status: 'waiting' }).find((a) => a.kind === 'merge')!;
    expect(merge).toBeTruthy();
    await hive.approve(merge.id);

    expect(read(join(repo, 'contact.js'))).toContain('form');
    expect(existsSync(join(repo, 'contact.test.js'))).toBe(true);
    expect(brain.goals.get(goal.id)).toMatchObject({ status: 'done' });
    expect(brain.goals.get(goal.id)!.spentTokens).toBeGreaterThan(0);
    expect(brain.search('verified', { shelf: 'site' }).length).toBe(2);
  });

  it('runs each insect in its own worktree with its own guard policy', async () => {
    const engine = new FakeEngine((req) => {
      if (req.role === 'queen') return planReply([[card('C-01', 'coder')]]);
      if (req.role === 'inspector') return { text: 'VERDICT: PASS' };
      return { text: 'STATUS: DONE', effects: (cwd) => writeFileSync(join(cwd, 'x.txt'), 'x') };
    });
    await makeHive(engine).submitGoal('g');
    await makeHive(engine).runUntilIdle().catch(() => {});
    const coder = engine.calls.find((c) => c.role === 'coder')!;
    expect(coder.cwd).not.toBe(repo);
    expect(coder.guard).toMatchObject({ workspace: coder.cwd, network: 'docs' });
    expect(coder.route).toMatchObject({ model: 'sonnet', effort: 'medium' });
    const queen = engine.calls.find((c) => c.role === 'queen')!;
    expect(queen.route).toMatchObject({ model: 'opus', effort: 'high' });
    expect(queen.guard.workspace).not.toBe(repo);
  });
});

describe('big plans and waves (Hive 02-D5, D11)', () => {
  it('a plan with more than one wave waits for approval, then runs wave by wave', async () => {
    const engine = new FakeEngine((req) => {
      if (req.role === 'queen') return planReply([[card('C-01', 'coder')], [card('C-02', 'coder')]]);
      if (req.role === 'inspector') return { text: 'VERDICT: PASS' };
      return { text: 'STATUS: DONE', effects: (cwd) => writeFileSync(join(cwd, `${cardOf(req)}.txt`), 'ok') };
    });
    const hive = makeHive(engine);
    const goal = await hive.submitGoal('Two-step goal');
    expect(goal.status).toBe('awaiting_approval');
    await hive.runUntilIdle();
    expect(engine.calls.filter((c) => c.role === 'coder')).toHaveLength(0);

    await hive.approve(brain.approvals.list({ status: 'waiting' }).find((a) => a.kind === 'plan')!.id);
    await hive.runUntilIdle();
    expect(engine.calls.filter((c) => c.role === 'coder').map(cardOf)).toEqual(['C-01', 'C-02']);
    expect(git(repo, 'show', `hive/${goal.id}:C-02.txt`)).toBe('ok');
  });

  it('a denied plan is cancelled and nothing runs', async () => {
    const engine = new FakeEngine((req) => (req.role === 'queen' ? planReply([[card('C-01', 'coder')], [card('C-02', 'coder')]]) : { text: 'STATUS: DONE' }));
    const hive = makeHive(engine);
    const goal = await hive.submitGoal('g');
    await hive.deny(brain.approvals.list({ status: 'waiting' })[0]!.id);
    await hive.runUntilIdle();
    expect(brain.goals.get(goal.id)?.status).toBe('cancelled');
    expect(engine.calls).toHaveLength(1);
  });

  it('with approveEveryPlan (Careful preset) a one-wave plan waits too', async () => {
    const engine = new FakeEngine((req) => (req.role === 'queen' ? planReply([[card('C-01', 'coder')]]) : { text: 'STATUS: DONE' }));
    const hive = makeHive(engine, { approveEveryPlan: true });
    const goal = await hive.submitGoal('g');
    expect(goal.status).toBe('awaiting_approval');
    const ask = brain.approvals.list({ status: 'waiting' })[0]!;
    expect(ask.kind).toBe('plan');
    expect(ask.whyItNeedsYou).toMatch(/Careful/);
    expect(engine.calls).toHaveLength(1);
  });
});

describe('cadence runs and their autonomy (Cadence 05-D6; Phase 3 A1)', () => {
  const oneWave = () => new FakeEngine((req) => (req.role === 'queen' ? planReply([[card('C-01', 'coder')]]) : { text: 'STATUS: DONE' }));
  const twoWaves = () => new FakeEngine((req) => (req.role === 'queen' ? planReply([[card('C-01', 'coder')], [card('C-02', 'coder')]]) : { text: 'STATUS: DONE' }));
  const run = { cadenceId: 'CAD-1', cadenceName: 'Weekly report' };

  it("'ask': even a one-wave plan waits, and the approval names the cadence; the goal remembers it", async () => {
    const goal = await makeHive(oneWave()).submitGoal('Report', { ...run, autonomy: 'ask', budgetTokens: 12_345 });
    expect(goal).toMatchObject({ status: 'awaiting_approval', cadenceId: 'CAD-1', budgetTokens: 12_345 });
    expect(brain.approvals.list({ status: 'waiting' })[0]!.whyItNeedsYou).toMatch(/cadence "Weekly report" is set to ask before every plan/);
  });

  it("'small-plans': a one-wave plan starts, a bigger one waits naming the cadence", async () => {
    expect((await makeHive(oneWave()).submitGoal('Report', { ...run, autonomy: 'small-plans' })).status).toBe('running');
    const big = await makeHive(twoWaves()).submitGoal('Report', { ...run, autonomy: 'small-plans' });
    expect(big.status).toBe('awaiting_approval');
    expect(brain.approvals.list({ status: 'waiting' })[0]!.whyItNeedsYou).toMatch(/cadence "Weekly report" planned more than one wave/);
  });

  it("'run': even a big plan starts on its own", async () => {
    const goal = await makeHive(twoWaves()).submitGoal('Report', { ...run, autonomy: 'run' });
    expect(goal.status).toBe('running');
    expect(brain.approvals.list({ status: 'waiting' }).filter((a) => a.kind === 'plan')).toHaveLength(0);
  });

  it("the Careful preset still wins over 'run'", async () => {
    const goal = await makeHive(oneWave(), { approveEveryPlan: true }).submitGoal('Report', { ...run, autonomy: 'run' });
    expect(goal.status).toBe('awaiting_approval');
    expect(brain.approvals.list({ status: 'waiting' })[0]!.whyItNeedsYou).toMatch(/Careful/);
  });

  it('configure() changes the limits for the next goal and dispatch', async () => {
    const engine = new FakeEngine((req) => (req.role === 'queen' ? planReply([[card('C-01', 'coder')]]) : { text: 'STATUS: DONE' }));
    const hive = makeHive(engine);
    hive.configure({ approveEveryPlan: true, defaultBudgetTokens: 1_000_000, insectCap: 1 });
    const goal = await hive.submitGoal('g');
    expect(goal.status).toBe('awaiting_approval');
    expect(goal.budgetTokens).toBe(1_000_000);
    expect(() => hive.configure({ insectCap: 0 })).toThrow(/at least 1/);
  });
});

describe('retry, escalation and the Queen\'s plan check', () => {
  it('a rejected card is retried with the reason and more effort, then passes', async () => {
    let inspections = 0;
    const engine = new FakeEngine((req) => {
      if (req.role === 'queen') return planReply([[card('C-01', 'coder')]]);
      if (req.role === 'inspector') return { text: ++inspections === 1 ? 'VERDICT: FAIL: email is not validated' : 'VERDICT: PASS' };
      return { text: 'STATUS: DONE', effects: (cwd) => writeFileSync(join(cwd, 'f.txt'), String(Date.now())) };
    });
    const hive = makeHive(engine);
    await hive.submitGoal('g');
    await hive.runUntilIdle();
    const coders = engine.calls.filter((c) => c.role === 'coder');
    expect(coders).toHaveLength(2);
    expect(coders[1]!.task).toContain('email is not validated');
    expect(coders[1]!.route.effort).toBe('high');
    expect(brain.approvals.list({ status: 'waiting' }).some((a) => a.kind === 'merge')).toBe(true);
  });

  it('a card that keeps failing is escalated and the goal is marked stuck', async () => {
    const engine = new FakeEngine((req) => {
      if (req.role === 'queen') return planReply([[card('C-01', 'coder')]]);
      if (req.role === 'inspector') return { text: 'VERDICT: FAIL: still wrong' };
      return { text: 'STATUS: DONE', effects: (cwd) => writeFileSync(join(cwd, 'f.txt'), String(Math.random())) };
    });
    const hive = makeHive(engine);
    const goal = await hive.submitGoal('g');
    await hive.runUntilIdle();
    expect(engine.calls.filter((c) => c.role === 'coder')).toHaveLength(3);
    expect(brain.goals.get(goal.id)?.status).toBe('stuck');
    expect(events.some((e) => e.type === 'goal-stuck')).toBe(true);
  });

  it('an invalid plan gets one correction round, then the goal is stuck', async () => {
    const engine = new FakeEngine(() => ({ text: '```json\n{"summary":"x","waves":[{"cards":[{"title":"t","brief":"b","caste":"designer","acceptance":["a"]}]}]}\n```' }));
    const goal = await makeHive(engine).submitGoal('g');
    expect(engine.calls).toHaveLength(2);
    expect(engine.calls[1]!.task).toMatch(/not valid.*designer/s);
    expect(goal.status).toBe('stuck');
  });
});

describe('approvals for blocked insects (Hive 02-D7)', () => {
  it('an action needing approval blocks the card; approving lets exactly that rule through', async () => {
    let coderRuns = 0;
    const engine = new FakeEngine((req) => {
      if (req.role === 'queen') return planReply([[card('C-01', 'coder')]]);
      if (req.role === 'inspector') return { text: 'VERDICT: PASS' };
      if (++coderRuns === 1) {
        return {
          text: 'I need a validation library.\nSTATUS: BLOCKED: add zod as a dependency',
          events: [{ kind: 'tool_result', toolUseId: 't1', isError: true, content: "Needs the user's approval [new-dependency]: Adding zod ..." }],
        };
      }
      return { text: 'STATUS: DONE', effects: (cwd) => writeFileSync(join(cwd, 'v.txt'), 'zod') };
    });
    const hive = makeHive(engine);
    await hive.submitGoal('g');
    await hive.runUntilIdle();

    const ask = brain.approvals.list({ status: 'waiting' })[0]!;
    expect(ask).toMatchObject({ kind: 'risky_action', title: 'add zod as a dependency' });
    expect(ask.whyItNeedsYou).toContain('new-dependency');

    await hive.approve(ask.id);
    await hive.runUntilIdle();
    const resumed = engine.calls.filter((c) => c.role === 'coder')[1]!;
    expect(resumed.guard.approvedRules).toEqual(['new-dependency']);
    expect(resumed.task).toContain('The user approved');
    expect(brain.approvals.list({ status: 'waiting' }).some((a) => a.kind === 'merge')).toBe(true);
  });
});

describe('Foreman, Treasurer and Watchdog reflexes', () => {
  it('never runs more insects at once than the user allows', async () => {
    const engine = new FakeEngine((req) => {
      if (req.role === 'queen') return planReply([['C-01', 'C-02', 'C-03', 'C-04'].map((id) => card(id, 'coder'))]);
      if (req.role === 'inspector') return { text: 'VERDICT: PASS' };
      // Long enough to overlap the next insect's worktree setup (git is slow on Windows); real insects work for minutes.
      return { text: 'STATUS: DONE', delayMs: 1_500, effects: (cwd) => writeFileSync(join(cwd, `${cardOf(req)}.txt`), 'x') };
    });
    const hive = makeHive(engine, { insectCap: 2 });
    await hive.submitGoal('g');
    await hive.runUntilIdle();
    expect(engine.calls.filter((c) => c.role === 'coder')).toHaveLength(4);
    expect(engine.maxConcurrentInsects).toBe(2);
  });

  it('stops handing out cards when the goal reaches its budget, and asks you', async () => {
    const engine = new FakeEngine((req) => {
      if (req.role === 'queen') return { ...planReply([[card('C-01', 'coder'), card('C-02', 'coder', { dependsOn: ['C-01'] })]]), tokens: 1_000 };
      if (req.role === 'inspector') return { text: 'VERDICT: PASS', tokens: 100 };
      return { text: 'STATUS: DONE', tokens: 1_000, effects: (cwd) => writeFileSync(join(cwd, `${cardOf(req)}.txt`), 'x') };
    });
    const hive = makeHive(engine);
    await hive.submitGoal('g', { budgetTokens: 2_000 });
    await hive.runUntilIdle();
    expect(engine.calls.filter((c) => c.role === 'coder').map(cardOf)).toEqual(['C-01']);
    const ask = brain.approvals.list({ status: 'waiting' }).find((a) => a.title.includes('budget'))!;
    expect(ask).toBeTruthy();
    await hive.approve(ask.id);
    await hive.runUntilIdle();
    expect(engine.calls.filter((c) => c.role === 'coder').map(cardOf)).toEqual(['C-01', 'C-02']);
  });

  it('pauses the whole hive when the engine is signed out', async () => {
    const engine = new FakeEngine((req) => (req.role === 'queen' ? planReply([[card('C-01', 'coder')]]) : { text: 'Invalid API key', ok: false, error: 'auth' }));
    const hive = makeHive(engine);
    await hive.submitGoal('g');
    await hive.runUntilIdle();
    expect(hive.paused).toBe(true);
    // A runner that can't name its engines gets the neutral wording, never "Claude Code".
    expect(events.find((e) => e.type === 'paused')?.message).toBe('The AI engine is signed out. Sign in, then resume the hive.');
    expect(brain.taskboard.list({ status: 'blocked' })).toHaveLength(1);
  });

  it('names the engine the signed-out insect run was routed to', async () => {
    const engine = Object.assign(
      new FakeEngine((req) => (req.role === 'queen' ? planReply([[card('C-01', 'coder')]]) : { text: 'not logged in', ok: false, error: 'auth' })),
      { name: (id: string) => (id === 'copilot' ? 'GitHub Copilot CLI' : id === 'claude' ? 'Claude Code' : undefined) },
    );
    // The Queen plans on Claude Code; the coder's card goes to Copilot, which is signed out.
    const hive = makeHive(engine, {
      route: (i) => routeCard(i, MODELS, i.role === 'queen' ? 'claude' : 'copilot'),
    });
    await hive.submitGoal('g');
    await hive.runUntilIdle();
    expect(hive.paused).toBe(true);
    expect(events.find((e) => e.type === 'paused')?.message).toBe('GitHub Copilot CLI is signed out. Sign in, then resume the hive.');
  });

  it('names the engine the signed-out Inspector run was routed to', async () => {
    const engine = Object.assign(
      new FakeEngine((req) => {
        if (req.role === 'queen') return planReply([[card('C-01', 'coder')]]);
        if (req.role === 'inspector') return { text: 'please log in', ok: false, error: 'auth' };
        return { text: 'STATUS: DONE', effects: (cwd) => writeFileSync(join(cwd, 'x.txt'), 'x') };
      }),
      { name: (id: string) => (id === 'gemini' ? 'Gemini CLI' : 'Claude Code') },
    );
    const hive = makeHive(engine, { route: (i) => routeCard(i, MODELS, i.role === 'inspector' ? 'gemini' : 'claude') });
    await hive.submitGoal('g');
    await hive.runUntilIdle();
    expect(hive.paused).toBe(true);
    expect(events.find((e) => e.type === 'paused')?.message).toBe('Gemini CLI is signed out. Sign in, then resume the hive.');
  });

  it('falls back to "The AI engine" when the runner does not know the routed engine', async () => {
    const engine = Object.assign(
      new FakeEngine((req) => (req.role === 'queen' ? planReply([[card('C-01', 'coder')]]) : { text: 'nope', ok: false, error: 'auth' })),
      { name: () => undefined },
    );
    const hive = makeHive(engine);
    await hive.submitGoal('g');
    await hive.runUntilIdle();
    expect(events.find((e) => e.type === 'paused')?.message).toBe('The AI engine is signed out. Sign in, then resume the hive.');
  });
});

describe('the local model in a goal (Phase 5 C1 findings)', () => {
  /** Coder cards on a free route (the local model), everything else on the paid one. */
  const route = (input: Parameters<typeof routeCard>[0]) =>
    input.role === 'coder'
      ? { ...routeCard(input, { strongest: 'flint', standard: 'flint', light: 'flint' }, 'local'), free: true, insteadOf: { engine: 'claude' as const, model: 'haiku' } }
      : routeCard(input, { strongest: 'opus', standard: 'sonnet', light: 'haiku' }, 'claude');

  it('a free run’s tokens never use up the goal’s token budget, but are still recorded', async () => {
    const engine = new FakeEngine((req) => {
      if (req.role === 'queen') return { ...planReply([[card('C-01', 'coder')]]), tokens: 1_000 };
      if (req.role === 'inspector') return { text: 'VERDICT: PASS', tokens: 1_000 };
      return { text: 'Built it.\nSTATUS: DONE', tokens: 350_000, effects: (cwd) => writeFileSync(join(cwd, 'x.js'), 'x\n') };
    });
    const hive = makeHive(engine, { route });
    const goal = await hive.submitGoal('Add x', { budgetTokens: 100_000 });
    await hive.runUntilIdle();
    // The local card ran and passed; no budget approval stopped the goal.
    expect(brain.approvals.list({ status: 'waiting' }).map((a) => a.kind)).toEqual(['merge']);
    expect(brain.goals.get(goal.id)!.spentTokens).toBeLessThan(100_000);
    const local = brain.outcomes.recent().find((o) => o.engine === 'local')!;
    expect(local).toMatchObject({ result: 'pass', insteadOf: { engine: 'claude', model: 'haiku' } });
    expect(local.tokensIn + local.tokensOut).toBeGreaterThanOrEqual(350_000);
  });

  it('an Inspector run that was stopped gives no verdict: the card waits in review, no attempt is used, nothing is failed', async () => {
    let inspections = 0;
    const engine = new FakeEngine((req) => {
      if (req.role === 'queen') return planReply([[card('C-01', 'coder')]]);
      if (req.role === 'inspector') return ++inspections === 1 ? { text: '', ok: false, error: 'stopped' } : { text: 'VERDICT: PASS' };
      return { text: 'Built it.\nSTATUS: DONE', effects: (cwd) => writeFileSync(join(cwd, 'x.js'), 'x\n') };
    });
    const hive = makeHive(engine, { route });
    const goal = await hive.submitGoal('Add x');
    await hive.runUntilIdle();
    const c = brain.taskboard.list({ goalId: goal.id })[0]!;
    // The stopped check said nothing about the work: no failed attempt, no "lesson", the local run not counted as failed.
    expect(c.attempts).toBe(0);
    expect(brain.search('Inspector run failed', { shelf: 'site' })).toEqual([]);
    expect(brain.outcomes.recent().find((o) => o.engine === 'local')?.result).not.toBe('fail');
    // The next pass inspects it again, and then it passes: the merge waits for approval.
    expect(c.status).toBe('done');
    expect(inspections).toBe(2);
    expect(brain.outcomes.recent().find((o) => o.engine === 'local')?.result).toBe('pass');
    expect(brain.approvals.list({ status: 'waiting' }).map((a) => a.kind)).toEqual(['merge']);
  });
});
