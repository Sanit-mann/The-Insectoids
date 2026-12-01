import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { BudgetsView, DigestView, HiveApi } from '@insectoids/shared';
import { type LaunchedApp, launchApp } from './support/launch';

/**
 * What the local model saved (Phase 5 B2). A goal runs on the scripted engine; then the e2e hook records local-model
 * runs for that goal the way the hive records them (each with the paid route it replaced) plus one paid run that
 * gives that route its price. Under e2e no card can run on a real local model, so the hook stands in for those runs;
 * the routing and recording are unit-tested in the harness. Budgets and the digest must show the saving.
 */
type Win = { insectoids: { hive: HiveApi; brainStatus(): Promise<{ state: string }> } };
type E2E = {
  __insectoidsE2E?: {
    seedLocalRuns?: (req: { goalId: string; runs: number; tokensEach: number; paid: { engine: string; model: string; tokens: number; costUsd: number } }) => Promise<{ recorded: number }>;
  };
};
let t: LaunchedApp;
let goalId = '';

test.beforeAll(async () => {
  t = await launchApp();
  await expect.poll(() => t.win.evaluate(async () => (await (globalThis as unknown as Win).insectoids.brainStatus()).state), { timeout: 30_000 }).toBe('ready');
  await t.win.evaluate(() => (globalThis as unknown as Win).insectoids.hive.command({ type: 'setManagers', scoutBeforePlanning: false }));
  expect(await t.win.evaluate(() => (globalThis as unknown as Win).insectoids.hive.command({ type: 'submitGoal', text: 'Write the release notes' }))).toEqual({ ok: true });
  await expect
    .poll(
      async () =>
        t.win.evaluate(async () => {
          const hive = (globalThis as unknown as Win).insectoids.hive;
          const s = await hive.snapshot();
          const plan = s.approvals.find((a) => a.kind === 'plan' && a.status === 'waiting');
          if (plan) await hive.command({ type: 'approve', approvalId: plan.id });
          return s.cards.length > 0 && s.cards.every((c) => c.status === 'done');
        }),
      { timeout: 90_000 },
    )
    .toBe(true);
  goalId = (await t.win.evaluate(async () => (await (globalThis as unknown as Win).insectoids.hive.budgets()).goals[0]?.id)) ?? '';
  expect(goalId).not.toBe('');
  // 4 local runs of 50,000 tokens each, measured against Claude Code's sonnet at $3 per million tokens
  // (one paid run of 100,000 tokens that cost $0.30): 200,000 tokens, about $0.60.
  const recorded = await t.app.evaluate(
    async (_electron, id) =>
      (globalThis as unknown as E2E).__insectoidsE2E!.seedLocalRuns!({ goalId: id, runs: 4, tokensEach: 50_000, paid: { engine: 'claude', model: 'claude-sonnet', tokens: 100_000, costUsd: 0.3 } }),
    goalId,
  );
  expect(recorded).toEqual({ recorded: 5 });
});

test.afterAll(async () => {
  await t?.close();
});

test('Budgets shows "Saved by your local model": runs, tokens and money, per day and per goal, marked as an estimate', async () => {
  const b: BudgetsView = await t.win.evaluate(() => (globalThis as unknown as Win).insectoids.hive.budgets());
  expect(b.saved).toMatchObject({ runs: 4, tokens: 200_000, usd: 0.6, unpricedRuns: 0, against: [{ engine: 'claude', model: 'claude-sonnet', runs: 4, priced: true }] });
  expect(b.saved.goals).toEqual([expect.objectContaining({ id: goalId, title: expect.stringMatching(/release notes/i), tokens: 200_000, usd: 0.6 })]);
  expect(b.saved.days).toHaveLength(1);

  const { win } = t;
  await win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Budgets' }).click();
  const saved = win.getByTestId('budget-saved');
  await expect(saved).toBeVisible({ timeout: 15_000 });
  await expect(saved.getByTestId('budget-saved-line')).toHaveText(
    "Your local model did 4 runs, about 200K tokens; on the paid route they'd have cost about $0.60 (estimate).",
  );
  await expect(saved.getByTestId('budget-saved-runs')).toContainText('4');
  await expect(saved.getByTestId('budget-saved-usd')).toContainText('Saved (estimate)');
  await expect(saved.getByTestId('budget-saved-usd')).toContainText('about $0.60');
  await expect(saved.getByTestId('budget-saved-days').getByRole('listitem')).toHaveCount(1);
  await expect(saved.getByTestId('budget-saved-goals')).toContainText(/release notes/i);
  await expect(saved.getByTestId('budget-saved-note')).toContainText('An estimate');
  await expect(saved.getByTestId('budget-saved-note')).toContainText('Claude Code claude-sonnet');

  const axe = await new AxeBuilder({ page: win }).setLegacyMode(true).include('[data-testid="budget-saved"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
});

test('the digest says it in one line', async () => {
  const d: DigestView = await t.win.evaluate(() => (globalThis as unknown as Win).insectoids.hive.digest());
  expect(d.saved).toBe("Your local model did 4 runs, about 200K tokens; on the paid route they'd have cost about $0.60 (estimate).");
  const { win } = t;
  await win.getByTestId('away-digest-button').click();
  await expect(win.getByTestId('digest-saved')).toHaveText(d.saved!);
});
