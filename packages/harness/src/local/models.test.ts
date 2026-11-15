import { describe, expect, it } from 'vitest';
import type { GpuInfo, HardwareInfo } from '@insectoids/shared';
import { LOCAL_MODELS, type LocalModelEntry, MODEL_MIN_AGE_DAYS, pickLocalModel, placeModel, usableGpuBytes, usableRamBytes } from './models';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const TODAY = '2026-11-15';

function nvidia(memoryBytes: number, ollama: GpuInfo['ollama'] = 'yes', name = 'NVIDIA GeForce RTX 4070 Laptop GPU'): GpuInfo {
  return { vendor: 'nvidia', name, memoryBytes, sharedMemory: false, integrated: false, ollama, ollamaWhy: null, computeCapability: '8.9', driverVersion: '616.92', source: 'nvidia-smi' };
}
const radeonBuiltIn: GpuInfo = { vendor: 'amd', name: 'AMD Radeon(TM) Graphics', memoryBytes: 512 * MIB, sharedMemory: false, integrated: true, ollama: 'no', ollamaWhy: 'built in', computeCapability: null, driverVersion: null, source: 'registry' };
function apple(ramBytes: number): GpuInfo {
  return { vendor: 'apple', name: 'Apple M3 Pro graphics', memoryBytes: ramBytes, sharedMemory: true, integrated: false, ollama: 'yes', ollamaWhy: null, computeCapability: null, driverVersion: null, source: 'os' };
}
function hw(gpus: GpuInfo[], ramBytes: number, freeBytes = 500 * GIB): HardwareInfo {
  return { os: 'win32', arch: 'x64', cpu: { model: 'cpu', cores: 16 }, ramBytes, gpus, disk: { path: 'C:\\Users\\sam\\.ollama\\models', freeBytes }, notes: [], checkedAt: 0 };
}
const ids = (xs: { entry: LocalModelEntry }[]): string[] => xs.map((x) => x.entry.id);

/** This PC: RTX 4070 Laptop 8 GB (8188 MiB), 31.3 GB RAM, the Radeon built into the processor. */
const THIS_PC = hw([nvidia(8188 * MIB), radeonBuiltIn], 33_595_191_296, 562 * GIB);

describe('this PC (RTX 4070 Laptop 8 GB, 31 GB RAM)', () => {
  it('picks Flint 40B, split with RAM much as Ollama really placed it (26% on the card), with Qwen3 8B to fall back on', () => {
    const r = pickLocalModel(THIS_PC, { today: TODAY });
    expect(r.pick?.entry.id).toBe('flint:40b');
    expect(r.pick?.placement).toBe('split');
    expect(Math.round(r.pick!.gpuShare * 100)).toBe(26);
    expect(r.pick?.reason).toBe(
      'Fits your NVIDIA GeForce RTX 4070 Laptop GPU (8 GB) and 31 GB RAM together: about 22 GB in use, 26% on the graphics card and the rest in RAM; a mixture-of-experts model (2.5B of 40B work on each word), so it stays quick.',
    );
    expect(r.fallback?.entry.id).toBe('qwen3:8b');
    expect(r.fallback?.placement).toBe('split');
    // Qwen3 8B: 7.3 GB at 16K, of which Ollama put 80% on this card; the rule says about 78%.
    expect(Math.round(r.fallback!.gpuShare * 100)).toBe(78);
    expect(ids(r.options)).toEqual(['flint:40b', 'qwen3-coder:30b', 'qwen3:8b', 'qwen3:4b']);
    expect(r.options.find((o) => o.entry.id === 'qwen3:4b')?.placement).toBe('gpu');
    // MiMo (dense, 8.5 GB) would leave too much off the card; Devstral (dense, 20 GB) too.
    expect(r.waiting).toEqual([]);
    expect(r.why).toBeNull();
  });

  it('Ollama keeps part of the card and the system keeps part of RAM', () => {
    expect(usableGpuBytes(8188 * MIB) / GIB).toBeCloseTo(5.7, 1);
    expect(usableRamBytes(32 * GIB) / GIB).toBe(24);
    expect(usableRamBytes(16 * GIB) / GIB).toBe(10);
    expect(usableRamBytes(4 * GIB)).toBe(0);
  });
});

describe('other computers', () => {
  it('8 GB card with 16 GB RAM: too little RAM for the big ones, so Qwen3 8B, then Qwen3 4B', () => {
    const r = pickLocalModel(hw([nvidia(8 * GIB)], 16 * GIB), { today: TODAY });
    expect(r.pick?.entry.id).toBe('qwen3:8b');
    expect(r.fallback?.entry.id).toBe('qwen3:4b');
  });

  it('24 GB card with 64 GB RAM: Flint, nearly all on the card; MiMo waits for the 14-day rule', () => {
    const r = pickLocalModel(hw([nvidia(24 * GIB, 'yes', 'NVIDIA GeForce RTX 4090')], 64 * GIB), { today: TODAY });
    expect(r.pick?.entry.id).toBe('flint:40b');
    expect(Math.round(r.pick!.gpuShare * 100)).toBe(93);
    expect(r.options.find((o) => o.entry.id === 'devstral:24b')?.placement).toBe('gpu');
    expect(r.waiting).toEqual([{ entry: expect.objectContaining({ id: 'mimo-v2.6:9b' }), availableOn: '2026-11-22' }]);
  });

  it('the 14-day rule: MiMo qualifies on its 14th day, not the day before', () => {
    const card12 = hw([nvidia(12 * GIB, 'yes', 'NVIDIA GeForce RTX 4070 Ti')], 16 * GIB);
    expect(pickLocalModel(card12, { today: '2026-11-21' }).pick?.entry.id).toBe('qwen3:8b');
    const r = pickLocalModel(card12, { today: '2026-11-22' });
    expect(r.pick?.entry.id).toBe('mimo-v2.6:9b');
    expect(r.pick?.placement).toBe('gpu');
    expect(r.pick?.reason).toBe('Fits on your NVIDIA GeForce RTX 4070 Ti (12 GB): about 9 GB in use, all on the graphics card, so it\'s quick.');
    expect(MODEL_MIN_AGE_DAYS).toBe(14);
  });

  it('no graphics card Ollama can use: only a small model, on the processor; too little RAM gives none, with why', () => {
    const r = pickLocalModel(hw([radeonBuiltIn], 16 * GIB), { today: TODAY });
    expect(ids(r.options)).toEqual(['qwen3:4b']);
    expect(r.pick?.placement).toBe('cpu');
    expect(r.pick?.reason).toMatch(/^Runs on your processor and 16 GB RAM \(about 5 GB in use\)/);
    expect(r.fallback).toBeNull();
    const tiny = pickLocalModel(hw([], 8 * GIB), { today: TODAY });
    expect(tiny.pick).toBeNull();
    expect(tiny.why).toBe('No graphics card Ollama can use was found, and 8 GB RAM is too little for even the smallest model.');
  });

  it('an NVIDIA card Ollama may not use (no nvidia-smi) counts as no card', () => {
    expect(pickLocalModel(hw([nvidia(8 * GIB, 'unknown')], 32 * GIB), { today: TODAY }).pick?.entry.id).toBe('qwen3:4b');
  });

  it('Apple silicon: about two thirds of the shared memory, everything on the graphics side', () => {
    const big = pickLocalModel({ ...hw([apple(36 * GIB)], 36 * GIB), os: 'darwin', arch: 'arm64' }, { today: TODAY });
    expect(big.pick?.entry.id).toBe('flint:40b');
    expect(big.pick?.placement).toBe('shared');
    expect(big.pick?.reason).toBe('Fits the 36 GB your Apple M3 Pro graphics shares with the system: about 22 GB in use.');
    const small = pickLocalModel({ ...hw([apple(16 * GIB)], 16 * GIB), os: 'darwin', arch: 'arm64' }, { today: TODAY });
    expect(small.pick?.entry.id).toBe('qwen3:8b');
  });
});

describe('disk space', () => {
  it('skips a model whose download (plus 2 GB, plus Ollama when it is missing) does not fit', () => {
    expect(pickLocalModel(hw([nvidia(8188 * MIB)], 32 * GIB, 10 * GIB), { today: TODAY }).pick?.entry.id).toBe('qwen3:8b');
    expect(pickLocalModel(hw([nvidia(8188 * MIB)], 32 * GIB, 8 * GIB), { today: TODAY, ollamaMissing: true }).pick?.entry.id).toBe('qwen3:4b');
    const none = pickLocalModel(hw([nvidia(8188 * MIB)], 32 * GIB, 4 * GIB), { today: TODAY });
    expect(none.pick).toBeNull();
    expect(none.why).toBe('Not enough free disk space: Flint 40B needs about 25 GB and 4 GB is free.');
  });

  it('when the free space is unknown, the disk check is left to the download', () => {
    expect(pickLocalModel({ ...THIS_PC, disk: null }, { today: TODAY }).pick?.entry.id).toBe('flint:40b');
  });
});

describe('placing one model', () => {
  it('a dense model splits only when three quarters stay on the card', () => {
    const dense = (memoryBytes: number): LocalModelEntry => ({ ...LOCAL_MODELS.find((m) => m.id === 'qwen3:8b')!, id: 'x', memoryBytes });
    const pc = hw([nvidia(8 * GIB)], 32 * GIB);
    expect(placeModel(dense(7 * GIB), pc)?.placement).toBe('split');
    expect(placeModel(dense(9 * GIB), pc)).toBeNull();
  });
});

describe('the table itself', () => {
  it('follows its rules', () => {
    const seen = new Set<string>();
    for (const m of LOCAL_MODELS) {
      expect(seen.has(m.id), m.id).toBe(false);
      seen.add(m.id);
      expect(m.id).toMatch(/^[a-z0-9][a-z0-9._-]*:[a-z0-9._-]+$/);
      expect(['Apache-2.0', 'MIT'], m.id).toContain(m.licence);
      expect(m.listedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(m.memoryBytes, `${m.id} holds at least its download in memory`).toBeGreaterThan(m.downloadBytes * 0.9);
      expect(m.contextLength).toBeGreaterThanOrEqual(16_384);
      expect(m.active === null, m.id).toBe(m.design === 'dense');
      if (m.checked) expect(m.digest, `${m.id} was checked, so its digest is known`).toMatch(/^[0-9a-f]{12}$/);
      else expect(m.note).toMatch(/Untested/);
    }
    expect(LOCAL_MODELS.some((m) => m.cpuOk)).toBe(true);
  });
});
