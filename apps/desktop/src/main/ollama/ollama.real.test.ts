import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIN_OLLAMA_VERSION, compareOllamaVersions } from '@insectoids/shared';
import { describe, expect, it } from 'vitest';
import { OllamaManager, findUserOllama, realOllamaDeps } from './manager';
import { checkSignature } from './signature';

/**
 * Opt-in (INSECTOIDS_REAL_OLLAMA=1): the real Ollama on this computer, read only. Nothing is downloaded, started or
 * stopped: it looks at 127.0.0.1:11434 and the installed program, and checks that program's signature on Windows.
 */
const real = process.env['INSECTOIDS_REAL_OLLAMA'] === '1';

describe.runIf(real)('the real Ollama on this computer', () => {
  it('is found and judged, without changing anything', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'insectoids-real-ollama-'));
    try {
      const m = new OllamaManager(realOllamaDeps({ appDir: join(dir, 'ollama'), host: '127.0.0.1:11434', amdGpu: async () => false, onChange: () => undefined }));
      const s = await m.recheck();
      console.log(`[real ollama] ${s.status} ${s.source ?? ''} ${s.version ?? ''}: ${s.message}`);
      expect(['running', 'stopped', 'too-old', 'missing']).toContain(s.status);
      if (s.status === 'running') {
        expect(s.source).toBe('user');
        expect(s.canStop).toBe(false);
        expect(compareOllamaVersions(s.version!, MIN_OLLAMA_VERSION)).toBeGreaterThanOrEqual(0);
      }
      expect(m.ownsProcess).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(process.platform === 'win32')("the installed ollama.exe is signed by Ollama Inc.", async () => {
    const program = await findUserOllama('win32', process.env);
    expect(program).not.toBeNull();
    expect(await checkSignature(program!)).toEqual({ ok: true, why: null });
  });
});
