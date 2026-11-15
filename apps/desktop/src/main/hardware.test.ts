import { describe, expect, it } from 'vitest';
import { pickLocalModel } from '@insectoids/harness';
import {
  DISPLAY_CLASS_KEY,
  type HardwareDeps,
  checkHardware,
  defaultHardwareDeps,
  hardwareSummary,
  nvidiaOllama,
  ollamaModelsDir,
  parseNvidiaSmi,
  parseRegQuery,
  primaryGpu,
  regBytes,
  windowsGpus,
} from './hardware';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

// ---- recorded outputs (this PC, 2026-11-15, unless noted) ----------------------------------------

const SMI_4070 = 'NVIDIA GeForce RTX 4070 Laptop GPU, 8188, 8.9, 616.92\r\n';
const REG_HEAD = `\r\n${DISPLAY_CLASS_KEY.replace('HKLM', 'HKEY_LOCAL_MACHINE')}`;
const REG_NAMES = `${REG_HEAD}\\0000\r\n    DriverDesc    REG_SZ    AMD Radeon(TM) Graphics\r\n${REG_HEAD}\\0001\r\n    DriverDesc    REG_SZ    NVIDIA GeForce RTX 4070 Laptop GPU\r\n\r\nEnd of search: 2 match(es) found.\r\n`;
const REG_QWORDS = `${REG_HEAD}\\0000\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x20000000\r\n${REG_HEAD}\\0001\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x1ffc00000\r\n\r\nEnd of search: 2 match(es) found.\r\n`;

/** A computer made of answers: `run` answers by program and first distinctive argument; everything else fails. */
function deps(o: {
  platform: NodeJS.Platform;
  arch?: string;
  cpu?: string;
  cores?: number;
  ram?: number;
  answers?: Record<string, string>;
  files?: Record<string, string>;
  dirs?: Record<string, string[]>;
  free?: Record<string, number>;
  env?: NodeJS.ProcessEnv;
}): HardwareDeps & { ran: string[] } {
  const ran: string[] = [];
  return {
    ran,
    platform: o.platform,
    arch: o.arch ?? 'x64',
    cpus: () => Array.from({ length: o.cores ?? 16 }, () => ({ model: o.cpu ?? 'AMD Ryzen 9 7940HS w/ Radeon 780M Graphics' })),
    totalmem: () => o.ram ?? 31 * GIB,
    run: async (command, args) => {
      ran.push([command, ...args].join(' '));
      const key = Object.keys(o.answers ?? {}).find((k) => `${command} ${args.join(' ')}`.includes(k));
      if (key === undefined) throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
      return o.answers![key]!;
    },
    readFile: async (f) => {
      if (o.files && f in o.files) return o.files[f]!;
      throw new Error(`ENOENT ${f}`);
    },
    readdir: async (d) => {
      if (o.dirs && d in o.dirs) return o.dirs[d]!;
      throw new Error(`ENOENT ${d}`);
    },
    statfs: async (d) => {
      if (o.free && d in o.free) return { bavail: BigInt(o.free[d]! / 4096), bsize: 4096 };
      throw new Error(`ENOENT ${d}`);
    },
    env: o.env ?? { USERPROFILE: 'C:\\Users\\sam', HOME: '/home/sam', SystemRoot: 'C:\\Windows' },
    now: () => 1_000,
  };
}

const WIN_MODELS = 'C:\\Users\\sam\\.ollama\\models';

describe('this PC (Windows, RTX 4070 Laptop + AMD Radeon built in)', () => {
  const pc = () =>
    deps({
      platform: 'win32',
      answers: { 'nvidia-smi.exe --query-gpu': SMI_4070, '/v DriverDesc': REG_NAMES, '/v HardwareInformation.qwMemorySize': REG_QWORDS },
      free: { 'C:\\Users\\sam\\.ollama': 412 * GIB },
    });

  it('finds the RTX 4070 with 8 GB first, usable by Ollama, and the built-in Radeon after it', async () => {
    const d = pc();
    const h = await checkHardware(d);
    expect(h.os).toBe('win32');
    expect(h.gpus.map((g) => [g.name, g.vendor, g.ollama, g.integrated])).toEqual([
      ['NVIDIA GeForce RTX 4070 Laptop GPU', 'nvidia', 'yes', false],
      ['AMD Radeon(TM) Graphics', 'amd', 'no', true],
    ]);
    expect(h.gpus[0]).toMatchObject({ memoryBytes: 8188 * MIB, computeCapability: '8.9', driverVersion: '616.92', source: 'nvidia-smi' });
    expect(h.gpus[1]).toMatchObject({ memoryBytes: 512 * MIB, source: 'registry' });
    expect(primaryGpu(h)?.name).toBe('NVIDIA GeForce RTX 4070 Laptop GPU');
    // The models folder doesn't exist yet: its parent's drive is measured.
    expect(h.disk).toEqual({ path: 'C:\\Users\\sam\\.ollama', freeBytes: 412 * GIB });
    expect(h.cpu).toEqual({ model: 'AMD Ryzen 9 7940HS w/ Radeon 780M Graphics', cores: 16 });
    expect(h.notes).toEqual([]);
    expect(hardwareSummary(h)).toBe('NVIDIA GeForce RTX 4070 Laptop GPU with 8 GB, 31 GB RAM, 412 GB free');
  });

  it('starts every program by its full path or name, never through a shell', async () => {
    const d = pc();
    await checkHardware(d);
    expect(d.ran[0]).toBe('C:\\Windows\\System32\\nvidia-smi.exe --query-gpu=name,memory.total,compute_cap,driver_version --format=csv,noheader,nounits');
    expect(d.ran.filter((r) => r.startsWith('C:\\Windows\\System32\\reg.exe query '))).toHaveLength(3);
    expect(d.ran.some((r) => /cmd|powershell|wmic/i.test(r))).toBe(false);
  });

  it('without nvidia-smi, the NVIDIA card comes from the registry with its full 8 GB (not a 4 GB cap) and "unknown"', async () => {
    const d = deps({ platform: 'win32', answers: { '/v DriverDesc': REG_NAMES, '/v HardwareInformation.qwMemorySize': REG_QWORDS } });
    const h = await checkHardware(d);
    expect(h.gpus[0]).toMatchObject({ vendor: 'nvidia', memoryBytes: 0x1ffc00000, ollama: 'unknown', source: 'registry' });
    expect(h.gpus[0]!.ollamaWhy).toMatch(/nvidia-smi didn't answer/);
    expect(h.notes).toContain("nvidia-smi isn't installed or didn't answer (normal without an NVIDIA card).");
    expect(h.notes).toContain("Couldn't read the free disk space where models would be kept.");
    expect(primaryGpu(h)?.vendor).toBe('nvidia');
  });

  it('nothing readable at all still gives an answer, with every gap said in words', async () => {
    const h = await checkHardware(deps({ platform: 'win32' }));
    expect(h.gpus).toEqual([]);
    expect(h.notes).toEqual([
      "nvidia-smi isn't installed or didn't answer (normal without an NVIDIA card).",
      "Couldn't read the graphics adapters from the registry.",
      'No graphics card Ollama can use was found: a model would run on the processor and RAM (slower).',
      "Couldn't read the free disk space where models would be kept.",
    ]);
    expect(hardwareSummary(h)).toBe('no graphics card Ollama can use, 31 GB RAM');
  });
});

describe('reading the outputs', () => {
  it('nvidia-smi: several cards, and fields a card can\'t report', () => {
    const gpus = parseNvidiaSmi('NVIDIA GeForce RTX 3090, 24576, 8.6, 560.94\nTesla K80, 11441, [N/A], 470.82\n\n');
    expect(gpus.map((g) => [g.name, g.memoryBytes, g.ollama])).toEqual([
      ['NVIDIA GeForce RTX 3090', 24576 * MIB, 'yes'],
      ['Tesla K80', 11441 * MIB, 'no'],
    ]);
    expect(gpus[1]!.computeCapability).toBeNull();
    expect(gpus[1]!.ollamaWhy).toMatch(/driver is too old/);
  });

  it("Ollama's NVIDIA rules: compute capability 5.0+, driver 550+, and 570+ for 5.0–6.2", () => {
    expect(nvidiaOllama('3.7', '560.10').ollama).toBe('no');
    expect(nvidiaOllama('8.6', '545.29').ollamaWhy).toBe('The NVIDIA driver is too old for Ollama (545.29); update it to 550 or newer.');
    expect(nvidiaOllama('6.1', '560.94').ollamaWhy).toBe('The NVIDIA driver is too old for Ollama (560.94); update it to 570 or newer.');
    expect(nvidiaOllama('6.1', '575.51').ollama).toBe('yes');
    expect(nvidiaOllama(null, '560.94').ollama).toBe('unknown');
  });

  it('registry values: QWORD, DWORD and little-endian binary; virtual adapters are not cards', () => {
    expect(regBytes({ type: 'REG_QWORD', data: '0x1ffc00000' })).toBe(8188 * MIB);
    expect(regBytes({ type: 'REG_DWORD', data: '0x20000000' })).toBe(512 * MIB);
    expect(regBytes({ type: 'REG_BINARY', data: '00000080' })).toBe(2 * GIB);
    expect(regBytes({ type: 'REG_SZ', data: 'x' })).toBeNull();
    expect(regBytes(undefined)).toBeNull();
    const names = `${REG_HEAD}\\0000\r\n    DriverDesc    REG_SZ    Microsoft Basic Display Adapter\r\n${REG_HEAD}\\0002\r\n    DriverDesc    REG_SZ    Parsec Virtual Display Adapter\r\n${REG_HEAD}\\0003\r\n    DriverDesc    REG_SZ    AMD Radeon RX 7900 XTX\r\n`;
    const binary = `${REG_HEAD}\\0003\r\n    HardwareInformation.MemorySize    REG_BINARY    00000000\r\n`;
    const qword = `${REG_HEAD}\\0003\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x600000000\r\n`;
    expect(windowsGpus(names, qword, binary).map((g) => [g.name, g.memoryBytes, g.ollama, g.integrated])).toEqual([['AMD Radeon RX 7900 XTX', 24 * GIB, 'yes', false]]);
    expect(parseRegQuery(names, 'DriverDesc').size).toBe(3);
  });

  it('AMD and Intel: built-in chips are never used for models; older AMD cards may not be supported', () => {
    const one = (name: string, mem: number | null) => windowsGpus(`${REG_HEAD}\\0000\r\n    DriverDesc    REG_SZ    ${name}\r\n`, mem ? `${REG_HEAD}\\0000\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x${mem.toString(16)}\r\n` : '', '')[0]!;
    expect(one('AMD Radeon RX 6700 XT', 12 * GIB)).toMatchObject({ ollama: 'unknown', integrated: false });
    expect(one('AMD Radeon 780M', 2 * GIB)).toMatchObject({ ollama: 'no', integrated: true });
    expect(one('Intel(R) UHD Graphics', 128 * MIB)).toMatchObject({ vendor: 'intel', ollama: 'no', integrated: true });
    expect(one('Intel(R) Arc(TM) A770 Graphics', 16 * GIB)).toMatchObject({ vendor: 'intel', ollama: 'unknown', integrated: false });
  });
});

describe('Linux', () => {
  it('an AMD card from sysfs, the built-in one after it, and no nvidia-smi', async () => {
    const h = await checkHardware(
      deps({
        platform: 'linux',
        dirs: { '/sys/class/drm': ['card0', 'card0-eDP-1', 'card1', 'renderD128', 'version'] },
        files: {
          '/sys/class/drm/card0/device/vendor': '0x1002\n',
          '/sys/class/drm/card0/device/mem_info_vram_total': `${512 * MIB}\n`,
          '/sys/class/drm/card1/device/vendor': '0x1002\n',
          '/sys/class/drm/card1/device/mem_info_vram_total': `${24 * GIB}\n`,
          '/sys/class/drm/card1/device/product_name': 'Radeon RX 7900 XTX\n',
        },
        free: { '/home/sam': 200 * GIB },
      }),
    );
    expect(h.gpus.map((g) => [g.name, g.memoryBytes, g.ollama, g.integrated, g.source])).toEqual([
      ['Radeon RX 7900 XTX', 24 * GIB, 'yes', false, 'sysfs'],
      ['AMD graphics card', 512 * MIB, 'no', true, 'sysfs'],
    ]);
    expect(h.disk).toEqual({ path: '/home/sam', freeBytes: 200 * GIB });
    expect(h.notes).toEqual(["nvidia-smi isn't installed or didn't answer (normal without an NVIDIA card)."]);
  });

  it('nvidia-smi wins over sysfs for NVIDIA cards', async () => {
    const h = await checkHardware(
      deps({
        platform: 'linux',
        answers: { 'nvidia-smi --query-gpu': 'NVIDIA GeForce RTX 4090, 24564, 8.9, 580.65\n' },
        dirs: { '/sys/class/drm': ['card0'] },
        files: { '/sys/class/drm/card0/device/vendor': '0x10de\n' },
      }),
    );
    expect(h.gpus).toHaveLength(1);
    expect(h.gpus[0]).toMatchObject({ name: 'NVIDIA GeForce RTX 4090', source: 'nvidia-smi', ollama: 'yes' });
  });
});

describe('macOS', () => {
  it('Apple silicon: graphics share the whole memory, and Ollama uses it', async () => {
    const h = await checkHardware(deps({ platform: 'darwin', arch: 'arm64', cpu: 'Apple M3 Pro', cores: 12, ram: 36 * GIB, free: { '/Users/sam/.ollama/models': 500 * GIB }, env: { HOME: '/Users/sam' } }));
    expect(h.gpus).toEqual([
      expect.objectContaining({ vendor: 'apple', name: 'Apple M3 Pro graphics', memoryBytes: 36 * GIB, sharedMemory: true, ollama: 'yes' }),
    ]);
    expect(h.notes).toEqual([]);
    expect(hardwareSummary(h)).toBe('Apple M3 Pro graphics (shares 36 GB with the system), 500 GB free');
  });

  it('an Intel Mac runs models on the processor, and says so', async () => {
    const h = await checkHardware(deps({ platform: 'darwin', arch: 'x64', cpu: 'Intel(R) Core(TM) i7-9750H', free: { '/Users/sam': 100 * GIB }, env: { HOME: '/Users/sam' } }));
    expect(h.gpus).toEqual([]);
    expect(h.notes).toEqual(['On Intel Macs, Ollama runs models on the processor and RAM, not the graphics card.']);
  });
});

describe('where models would be kept', () => {
  it("Ollama's usual folder, or OLLAMA_MODELS when set", () => {
    expect(ollamaModelsDir({ USERPROFILE: 'C:\\Users\\sam' }, 'win32')).toBe(WIN_MODELS);
    expect(ollamaModelsDir({ HOME: '/home/sam' }, 'linux')).toBe('/home/sam/.ollama/models');
    expect(ollamaModelsDir({ HOME: '/home/sam', OLLAMA_MODELS: ' /data/models ' }, 'linux')).toBe('/data/models');
  });
});

// Opt-in: the real check on this computer (INSECTOIDS_REAL_HARDWARE=1). Prints what it found.
describe.skipIf(!process.env['INSECTOIDS_REAL_HARDWARE'])('the real computer', () => {
  it('reads this computer', async () => {
    const h = await checkHardware(defaultHardwareDeps());
    console.log(JSON.stringify(h, null, 2));
    console.log(hardwareSummary(h));
    expect(h.ramBytes).toBeGreaterThan(0);
    expect(h.disk?.freeBytes ?? 0).toBeGreaterThan(0);
    const want = process.env['INSECTOIDS_REAL_HARDWARE_GPU'];
    if (want) expect(primaryGpu(h)?.name).toContain(want);
    // The model table's pick for this computer (A2).
    const r = pickLocalModel(h, { today: new Date().toISOString().slice(0, 10) });
    console.log(`Pick: ${r.pick?.entry.id ?? 'none'} (${r.pick?.reason ?? r.why}); fallback: ${r.fallback?.entry.id ?? 'none'}`);
  });
});
