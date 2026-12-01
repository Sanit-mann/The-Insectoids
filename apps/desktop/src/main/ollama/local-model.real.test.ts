import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nextSmaller, pickLocalModel } from '@insectoids/harness';
import { describe, expect, it } from 'vitest';
import { checkHardware } from '../hardware';
import { LocalModelSetup } from './local-model';
import { OllamaManager, realOllamaDeps } from './manager';

/**
 * Opt-in, and only with the user's yes (INSECTOIDS_REAL_MODEL=<model from the table>, e.g. qwen3:8b): the real pull
 * and check on this computer, against the Ollama on 127.0.0.1:11434. It DOWNLOADS the model when it isn't there
 * (its size is in the table) and leaves the model and the app's copy in Ollama when it passes.
 */
const model = process.env['INSECTOIDS_REAL_MODEL'];

describe.runIf(Boolean(model))('the real local model on this computer', () => {
  it(`pulls and checks ${model}`, { timeout: 3 * 60 * 60_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'insectoids-real-model-'));
    try {
      const hw = await checkHardware();
      const pick = pickLocalModel(hw, { today: new Date().toISOString().slice(0, 10) });
      const entry = pick.options.find((o) => o.entry.id === model)?.entry;
      expect(entry, `${model} isn't a table model that fits this computer (fits: ${pick.options.map((o) => o.entry.id).join(', ')})`).toBeDefined();
      const ollama = new OllamaManager(realOllamaDeps({ appDir: join(dir, 'ollama'), host: '127.0.0.1:11434', amdGpu: async () => false, onChange: () => undefined }));
      let lastPct = -10;
      const setup = new LocalModelSetup({
        baseUrl: () => ollama.url,
        ensureRunning: () => ollama.recheck(),
        fetch: (i, init) => fetch(i, init),
        onChange: (s) => {
          const pct = s.progress && s.progress.total ? Math.floor((s.progress.completed / s.progress.total) * 100) : null;
          if (pct === null || pct >= lastPct + 10) {
            if (pct !== null) lastPct = pct;
            console.log(`[real model] ${s.status}: ${s.message}`);
          }
        },
        now: () => Date.now(),
        log: (line) => console.log(line),
      });
      const s = await setup.setup(entry!, nextSmaller(pick, entry!.id));
      console.log(`[real model] RESULT ${JSON.stringify(s, null, 2)}`);
      expect(['ready', 'too-slow']).toContain(s.status);
      expect(s.result?.check.toolCall).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
