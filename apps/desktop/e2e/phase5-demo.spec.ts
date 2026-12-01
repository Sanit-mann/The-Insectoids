/**
 * Phase 5 demo (step C1): Local First. The real app on a throwaway copy of the tiny-text sample project, with a
 * throwaway profile (setup from the start).
 *
 *   INSECTOIDS_DEMO5=real → this computer's own hardware and Ollama (127.0.0.1:11434, used as it is, never stopped),
 *                           the table's pick for it, and real engines: Claude Code (the user's subscription: usage is
 *                           spent, so the user says yes first, after a cost estimate) and the local model through
 *                           OpenCode (free, nothing leaves the PC)
 *   INSECTOIDS_DEMO5=fake → a dry run of this runner: the scripted engine, a fake Ollama on a free loopback port, and
 *                           the e2e hook standing in for local runs (no tokens, nothing downloaded)
 *   unset                 → skipped (never part of the normal test suite)
 *
 * What it shows (docs/plans/phase-5-local-first.md, goal at the top):
 * 1. On a fresh setup the app offers a free local model: it reads the hardware, picks a model that runs well here,
 *    names what it downloads (here: nothing, it's already in Ollama), checks it (speed and a tool call) and adds it as
 *    a provider.
 * 2. A goal runs with its light card on the local model and its harder work on Claude Code; every run says which and why.
 * 3. Budgets and the "while you were away" digest show what the local model saved, marked as an estimate.
 * The goal's merge is approved, its change is on main, and the sample project's tests still pass.
 *
 * Everything lands in demo-runs/<timestamp>-phase5[-fake]/: the sample project, screenshots, summary.json.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Page, expect, test } from '@playwright/test';
import { type BudgetsView, type DigestView, E2E_OLLAMA_HOST_ENV, type HiveSnapshot, type LocalModelOverview, type ProviderView } from '@insectoids/shared';
import { type AppWindow, launchApp } from './support/launch';
import { freeLoopbackPort, startUserOllama } from './support/ollama-release';
import { makeSampleProject, runSampleTests } from './support/sample-project';

const MODE = process.env['INSECTOIDS_DEMO5'];
const REAL = MODE === 'real';
const MIN = 60_000;

test.skip(MODE !== 'real' && MODE !== 'fake', 'Phase 5 demo runs only with INSECTOIDS_DEMO5=real or fake.');

/** Two cards: the code goes to Claude Code (normal priority), the README note is light work for the local model. */
const GOAL = REAL
  ? [
      'Add a reverseWords(text) function to tiny-text: it returns the words of the text in reverse order, joined by single spaces.',
      'Plan it as one wave with exactly two cards.',
      'Card 1, a coder card with normal priority: export reverseWords from src/index.js and add tests with node:test in test/reverse-words.test.js.',
      'Card 2, a documenter card with low priority: add a short "reverseWords" section with one example to README.md, and change nothing else.',
      'Keep the library dependency-free; `node --test` must pass.',
    ].join(' ')
  : 'Add a farewell function to tiny-text';

const runDir = join(fileURLToPath(new URL('../../..', import.meta.url)), 'demo-runs', `${new Date().toISOString().replace(/[:.]/g, '-')}-phase5${REAL ? '' : '-fake'}`);
const shot = (win: Page, name: string) => win.screenshot({ path: join(runDir, 'screens', `${name}.png`) });
const snap = (win: Page): Promise<HiveSnapshot> => win.evaluate(() => (globalThis as unknown as AppWindow).insectoids.hive.snapshot());
const cmd = (win: Page, c: Parameters<AppWindow['insectoids']['hive']['command']>[0]) =>
  win.evaluate(async (x) => {
    const r = await (globalThis as unknown as AppWindow).insectoids.hive.command(x);
    if (!r.ok) throw new Error(`${x.type}: ${r.error}`);
  }, c);
const overview = (win: Page): Promise<LocalModelOverview> => win.evaluate(() => (globalThis as unknown as AppWindow).insectoids.localModel.overview());
const nav = (win: Page, screen: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: screen, exact: true }).click();
const lastActivity = (s: HiveSnapshot): string => s.activity.slice(-15).map((a) => `- ${a.message}`).join('\n');

async function waitFor<T>(win: Page, what: string, timeoutMs: number, goalId: string | null, pick: (s: HiveSnapshot) => T | undefined | null | false): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const s = await snap(win);
    const hit = pick(s);
    if (hit) return hit;
    const goal = goalId ? s.goals.find((g) => g.id === goalId) : undefined;
    if (goal && (goal.status === 'stuck' || goal.status === 'cancelled')) throw new Error(`Goal ${goal.status} while waiting for ${what}. Last activity:\n${lastActivity(s)}`);
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}. Last activity:\n${lastActivity(s)}`);
    await win.waitForTimeout(REAL ? 3000 : 500);
  }
}

test('Phase 5 demo: a free local model set up for the user, light work on it, harder work on Claude Code, the savings shown', async () => {
  test.setTimeout(REAL ? 60 * MIN : 8 * MIN);
  mkdirSync(join(runDir, 'screens'), { recursive: true });
  const repo = makeSampleProject(join(runDir, 'tiny-text'));
  const summary: Record<string, unknown> = { mode: MODE, startedAt: new Date().toISOString() };

  // Real: this computer's Ollama and hardware. Fake: a stand-in Ollama that already has the pick in it.
  let fakeOllama: { close(): Promise<void> } | null = null;
  let host = '127.0.0.1:11434';
  if (!REAL) {
    const port = await freeLoopbackPort();
    host = `127.0.0.1:${port}`;
    fakeOllama = await startUserOllama(port, '0.40.19', { FAKE_OLLAMA_MODELS: 'flint:40b,qwen3:8b', FAKE_OLLAMA_PULL_MS: '200' });
  }
  const { win, app, close } = await launchApp({
    repo,
    onboarded: false,
    env: {
      INSECTOIDS_ENGINE: REAL ? 'claude' : 'fake',
      [E2E_OLLAMA_HOST_ENV]: host,
      ...(REAL ? { INSECTOIDS_E2E_REAL_HARDWARE: '1' } : {}),
    },
  });
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1280, 900));

    // ---- 1. The offer on a fresh setup -------------------------------------------------------------------
    await win.getByRole('button', { name: 'Get started' }).click();
    await win.getByRole('button', { name: 'Use this folder' }).click();
    await expect(win.getByTestId('setup-step-label')).toHaveText(/Step 3 of 9 · AI engines/);
    const offer = win.getByTestId('setup-local-model');
    await expect(offer.getByTestId('local-model-offer-summary')).toBeVisible({ timeout: 2 * MIN });
    const before = await overview(win);
    summary['hardware'] = before.hardware;
    summary['ollama'] = { status: before.ollama.status, source: before.ollama.source, version: before.ollama.version };
    summary['offer'] = { pick: before.pick, fallback: before.fallback, options: before.options.map((o) => ({ model: o.model, installed: o.installed, reason: o.reason })) };
    summary['offerSummary'] = await offer.getByTestId('local-model-offer-summary').innerText();
    expect(before.pick, before.why ?? '').not.toBeNull();
    expect(before.ollama.status).toBe('running');
    await shot(win, '1-offer');
    await offer.getByTestId('local-model-setup').click();
    await expect(offer.getByText('The local model is ready').or(offer.getByText("It works, but it's slow here"))).toBeVisible({ timeout: 10 * MIN });
    const after = await overview(win);
    summary['setup'] = after.setup;
    expect(after.current?.result.check.toolCall).toBe(true);
    await shot(win, '1-ready');
    const providers: ProviderView[] = await win.evaluate(() => (globalThis as unknown as AppWindow).insectoids.providers.list());
    summary['provider'] = providers.find((p) => p.id === 'local-model');
    expect(summary['provider']).toMatchObject({ managed: 'local-model', status: 'ready' });
    // The rest of setup isn't what this demo shows: finish it, and reload so the window leaves the wizard.
    expect(await win.evaluate(async () => (await (globalThis as unknown as AppWindow).insectoids.setup.finish()).ok)).toBe(true);
    await win.reload();

    // ---- 2. A goal: light work local, harder work on Claude Code ------------------------------------------
    await expect(win.getByTestId('brain-status')).toHaveAttribute('data-state', 'ready', { timeout: MIN });
    await expect(win.getByLabel('Message the Queen')).toBeEnabled({ timeout: MIN });
    await cmd(win, { type: 'setManagers', scoutBeforePlanning: false });
    await cmd(win, { type: 'checkEngine' });
    const engines = await waitFor(win, 'the engine checks', 3 * MIN, null, (s) => !s.engines.some((e) => e.state === 'checking') && s.engines);
    summary['engines'] = engines.map((e) => ({ id: e.id, state: e.state, version: e.version ?? null, message: e.message }));
    if (REAL) {
      for (const id of ['claude', 'local'] as const) {
        const e = engines.find((x) => x.id === id);
        if (e?.state !== 'ready') throw new Error(`${id} is not ready (${e?.state ?? 'not listed'}): ${e?.message ?? ''}`);
      }
      await cmd(win, { type: 'setEngineOrder', order: ['claude', 'local'] });
    }

    await cmd(win, { type: 'submitGoal', text: GOAL, budgetTokens: 400_000 });
    const goalId = await waitFor(win, 'the goal', MIN, null, (s) => s.goals.find((g) => g.text === GOAL)?.id);
    let approving = true;
    void (async () => {
      while (approving) {
        const s = await snap(win).catch(() => null);
        const plan = s?.approvals.find((a) => a.goalId === goalId && a.status === 'waiting' && a.kind === 'plan');
        if (plan) await cmd(win, { type: 'approve', approvalId: plan.id }).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 1000));
      }
    })();
    const mergeId = await waitFor(win, 'the merge approval', REAL ? 40 * MIN : 3 * MIN, goalId, (s) => {
      for (const a of s.approvals.filter((x) => x.goalId === goalId && x.status === 'waiting')) {
        if (a.kind === 'merge') return a.id;
        if (a.kind !== 'plan') throw new Error(`The goal asks for an approval the demo leaves to the user: ${a.kind} "${a.title}".`);
      }
      return undefined;
    });
    approving = false;
    await nav(win, 'Hive');
    await shot(win, '2-hive');
    await cmd(win, { type: 'approve', approvalId: mergeId });
    await waitFor(win, 'the merge', 3 * MIN, goalId, (s) => s.goals.find((g) => g.id === goalId && g.status === 'done'));
    const tests = runSampleTests(repo);
    summary['sampleTests'] = { ok: tests.ok, tail: tests.output.split('\n').slice(-8).join('\n') };
    expect(tests.ok, tests.output).toBe(true);

    if (!REAL) {
      // Under the scripted engine no card can run on a local model: the e2e hook records the local runs it stands in for.
      await app.evaluate(
        async (_e, id) =>
          (globalThis as unknown as { __insectoidsE2E: { seedLocalRuns: (r: unknown) => Promise<unknown> } }).__insectoidsE2E.seedLocalRuns({
            goalId: id,
            runs: 2,
            tokensEach: 40_000,
            paid: { engine: 'claude', model: 'claude-sonnet', tokens: 100_000, costUsd: 0.3 },
          }),
        goalId,
      );
    }

    // Every run of the goal: which engine, which model, why.
    const budgets: BudgetsView = await win.evaluate(() => (globalThis as unknown as AppWindow).insectoids.hive.budgets());
    const runs = budgets.routing
      .filter((r) => r.runId.startsWith(`${goalId}:`))
      .map((r) => ({ role: r.role, title: r.title, engine: r.engine, model: r.model, why: r.rule, outcome: r.outcome, tokens: r.tokens, costUsd: r.costUsd }));
    summary['runs'] = runs;
    expect(runs.every((r) => r.why.length > 0)).toBe(true);
    if (REAL) {
      expect(runs.some((r) => r.engine === 'local'), JSON.stringify(runs, null, 2)).toBe(true);
      expect(runs.some((r) => r.engine === 'claude')).toBe(true);
      expect(runs.filter((r) => r.role === 'queen' || r.role === 'inspector').every((r) => r.engine === 'claude')).toBe(true);
    }

    // ---- 3. What the local model saved ---------------------------------------------------------------------
    summary['saved'] = budgets.saved;
    expect(budgets.saved.runs).toBeGreaterThan(0);
    expect(budgets.saved.line).toMatch(/\(estimate\)|tokens only/);
    await nav(win, 'Budgets');
    await expect(win.getByTestId('budget-saved')).toBeVisible({ timeout: 30_000 });
    await win.getByTestId('budget-saved').scrollIntoViewIfNeeded();
    await shot(win, '3-budgets-saved');
    const digest: DigestView = await win.evaluate(() => (globalThis as unknown as AppWindow).insectoids.hive.digest());
    summary['digestSaved'] = digest.saved;
    expect(digest.saved).toBe(budgets.saved.line);
    await win.getByTestId('away-digest-button').click();
    await expect(win.getByTestId('digest-saved')).toBeVisible();
    await shot(win, '3-digest');
    summary['passed'] = true;
  } finally {
    // Every run's route, also when the demo stopped early (what ran where, why, and how it ended).
    if (!summary['runs']) {
      const b = await win.evaluate(() => (globalThis as unknown as AppWindow).insectoids.hive.budgets()).catch(() => null);
      if (b) summary['runsSoFar'] = b.routing.map((r) => ({ role: r.role, title: r.title, engine: r.engine, model: r.model, why: r.rule, outcome: r.outcome, tokens: r.tokens, costUsd: r.costUsd }));
    }
    summary['endedAt'] = new Date().toISOString();
    writeFileSync(join(runDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
    await close();
    await fakeOllama?.close();
  }
});
