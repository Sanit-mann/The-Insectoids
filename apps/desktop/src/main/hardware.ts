import { execFile } from 'node:child_process';
import { readFile, readdir, statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { GpuInfo, HardwareInfo } from '@insectoids/shared';

/**
 * The hardware check (Phase 5 A1; Onboarding 08-D9): what this computer can run, read with plain code.
 *
 * - NVIDIA: `nvidia-smi` (name, memory, compute capability, driver), started without a shell.
 * - Windows: the display adapters' registry entries (`reg query`, no shell): their names and
 *   `HardwareInformation.qwMemorySize`. WMI's `AdapterRAM` is not used: it is 32-bit and stops at 4 GB.
 * - Linux: `/sys/class/drm/card*` (vendor, `mem_info_vram_total` for AMD).
 * - macOS: Apple silicon shares one memory between graphics and system; Intel Macs run models on the processor.
 * - RAM and CPU from Node's `os`; free disk space with `fs.statfs` where models would be kept.
 *
 * Every source is optional and every failure becomes a plain-words note. Nothing about the computer leaves it.
 */

export interface HardwareDeps {
  platform: NodeJS.Platform;
  arch: string;
  cpus(): readonly { model: string }[];
  totalmem(): number;
  /** Runs a program without a shell; resolves with stdout, rejects when it's missing, fails or times out. */
  run(command: string, args: readonly string[]): Promise<string>;
  readFile(file: string): Promise<string>;
  readdir(dir: string): Promise<string[]>;
  statfs(dir: string): Promise<{ bavail: number | bigint; bsize: number | bigint }>;
  env: NodeJS.ProcessEnv;
  now(): number;
}

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const RUN_TIMEOUT_MS = 8_000;

export function defaultHardwareDeps(): HardwareDeps {
  return {
    platform: process.platform,
    arch: process.arch,
    cpus: () => os.cpus(),
    totalmem: () => os.totalmem(),
    run: (command, args) =>
      new Promise((resolve, reject) => {
        execFile(command, [...args], { timeout: RUN_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * MIB }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
      }),
    readFile: (f) => readFile(f, 'utf8'),
    readdir: (d) => readdir(d),
    statfs: (d) => statfs(d),
    env: process.env,
    now: () => Date.now(),
  };
}

/** Where Ollama keeps models by default (its usual folder; OLLAMA_MODELS moves it). */
export function ollamaModelsDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const set = env['OLLAMA_MODELS']?.trim();
  if (set) return set;
  const P = platform === 'win32' ? path.win32 : path.posix;
  const home = (platform === 'win32' ? env['USERPROFILE'] : env['HOME']) || os.homedir();
  return P.join(home, '.ollama', 'models');
}

// ---- NVIDIA -------------------------------------------------------------------------------------

export const NVIDIA_SMI_ARGS = ['--query-gpu=name,memory.total,compute_cap,driver_version', '--format=csv,noheader,nounits'] as const;

/** Ollama's NVIDIA rules (docs.ollama.com/gpu): compute capability 5.0+, driver 550+ (570+ for 5.0–6.2). */
export function nvidiaOllama(cc: string | null, driver: string | null): Pick<GpuInfo, 'ollama' | 'ollamaWhy'> {
  const ccNum = cc ? Number(cc) : NaN;
  const major = driver ? Number(driver.split('.')[0]) : NaN;
  if (Number.isFinite(ccNum) && ccNum < 5) return { ollama: 'no', ollamaWhy: `This card is too old for Ollama (compute capability ${cc}; it needs 5.0 or newer).` };
  if (Number.isFinite(major)) {
    const needs = Number.isFinite(ccNum) && ccNum < 6.3 ? 570 : 550;
    if (major < needs) return { ollama: 'no', ollamaWhy: `The NVIDIA driver is too old for Ollama (${driver}); update it to ${needs} or newer.` };
  }
  if (!Number.isFinite(ccNum) || !Number.isFinite(major)) return { ollama: 'unknown', ollamaWhy: "Couldn't read this card's compute capability or driver version." };
  return { ollama: 'yes', ollamaWhy: null };
}

/** `nvidia-smi --query-gpu=name,memory.total,compute_cap,driver_version --format=csv,noheader,nounits` → cards. */
export function parseNvidiaSmi(csv: string): GpuInfo[] {
  const out: GpuInfo[] = [];
  for (const line of csv.split(/\r?\n/)) {
    const cells = line.split(',').map((c) => c.trim());
    if (cells.length < 2 || !cells[0]) continue;
    const [name, mib, cc, driver] = cells;
    const memMib = Number(mib);
    const known = (v: string | undefined): string | null => (v && !/^\[?n\/?a\]?$/i.test(v) && !/not supported/i.test(v) ? v : null);
    const computeCapability = known(cc);
    const driverVersion = known(driver);
    out.push({
      vendor: 'nvidia',
      name: name!,
      memoryBytes: Number.isFinite(memMib) && memMib > 0 ? Math.round(memMib * MIB) : null,
      sharedMemory: false,
      integrated: false,
      ...nvidiaOllama(computeCapability, driverVersion),
      computeCapability,
      driverVersion,
      source: 'nvidia-smi',
    });
  }
  return out;
}

// ---- naming rules shared by Windows and Linux -------------------------------------------------------

export function vendorOf(name: string): GpuInfo['vendor'] {
  if (/nvidia|geforce|quadro|tesla|\brtx\b/i.test(name)) return 'nvidia';
  if (/\bamd\b|radeon|\bati\b/i.test(name)) return 'amd';
  if (/intel/i.test(name)) return 'intel';
  if (/apple/i.test(name)) return 'apple';
  return 'other';
}

/** Built into the processor: AMD "Radeon Graphics"/Vega/7x0M, Intel UHD/Iris/HD (not Arc), or 2 GB or less. */
export function isIntegrated(name: string, vendor: GpuInfo['vendor'], memoryBytes: number | null): boolean {
  if (vendor === 'amd' && /radeon\s*(\(tm\))?\s*graphics|vega\s*\d*\s*graphics|radeon\s*\d{3}m\b/i.test(name) && !/\brx\b|\bpro\b/i.test(name)) return true;
  if (vendor === 'intel' && !/\barc\b/i.test(name)) return true;
  return memoryBytes !== null && memoryBytes <= 2 * GIB && vendor !== 'nvidia';
}

/** Ollama on AMD (docs.ollama.com/gpu): ROCm covers the Radeon RX 7600–7900 and newer, and PRO W7500–W7900. */
function amdOllama(name: string, integrated: boolean): Pick<GpuInfo, 'ollama' | 'ollamaWhy'> {
  if (integrated) return { ollama: 'no', ollamaWhy: 'It is built into the processor, so models run on the processor and RAM instead.' };
  if (/\brx\s*(7[6-9]\d\d|9\d\d\d)|\bw7[5-9]00\b/i.test(name)) return { ollama: 'yes', ollamaWhy: null };
  return { ollama: 'unknown', ollamaWhy: 'Ollama supports only some AMD cards (Radeon RX 7600 and newer); on others models run on the processor.' };
}

function otherOllama(vendor: GpuInfo['vendor'], integrated: boolean): Pick<GpuInfo, 'ollama' | 'ollamaWhy'> {
  if (integrated) return { ollama: 'no', ollamaWhy: 'It is built into the processor, so models run on the processor and RAM instead.' };
  if (vendor === 'intel') return { ollama: 'unknown', ollamaWhy: "Ollama doesn't officially support Intel graphics cards; models may run on the processor." };
  return { ollama: 'no', ollamaWhy: 'Ollama runs models only on NVIDIA, some AMD and Apple graphics.' };
}

function fromName(name: string, memoryBytes: number | null, source: string): GpuInfo {
  const vendor = vendorOf(name);
  const integrated = isIntegrated(name, vendor, memoryBytes);
  const rule =
    vendor === 'nvidia'
      ? { ollama: 'unknown' as const, ollamaWhy: "nvidia-smi didn't answer, so the driver and compute capability couldn't be checked." }
      : vendor === 'amd'
        ? amdOllama(name, integrated)
        : otherOllama(vendor, integrated);
  return { vendor, name, memoryBytes, sharedMemory: false, integrated, ...rule, computeCapability: null, driverVersion: null, source };
}

// ---- Windows registry ---------------------------------------------------------------------------

/** The display adapters' class key: one numbered subkey (0000, 0001, …) per adapter. */
export const DISPLAY_CLASS_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}';

/** `reg query <key> /s /v <name>` → { subkey → raw value text } ("0x20000000", "AMD Radeon(TM) Graphics", "00 00 00 20"). */
export function parseRegQuery(text: string, valueName: string): Map<string, { type: string; data: string }> {
  const out = new Map<string, { type: string; data: string }>();
  let key: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (/^HKEY_/i.test(line)) {
      key = line.split('\\').pop() ?? null;
      continue;
    }
    const m = /^\s+(\S.*?)\s{2,}(REG_\w+)\s{2,}(.*)$/.exec(line) ?? /^\s+(\S.*?)\s{2,}(REG_\w+)\s*$/.exec(line);
    if (key && m && m[1]!.toLowerCase() === valueName.toLowerCase()) out.set(key, { type: m[2]!, data: (m[3] ?? '').trim() });
  }
  return out;
}

/** A registry memory size → bytes: REG_QWORD/REG_DWORD hex, or REG_BINARY little-endian bytes. */
export function regBytes(v: { type: string; data: string } | undefined): number | null {
  if (!v || !v.data) return null;
  if (v.type === 'REG_QWORD' || v.type === 'REG_DWORD') {
    const n = Number.parseInt(v.data, 16);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  if (v.type === 'REG_BINARY') {
    const hex = v.data.replace(/\s+/g, '');
    if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2) return null;
    let n = 0;
    for (let i = hex.length - 2; i >= 0; i -= 2) n = n * 256 + Number.parseInt(hex.slice(i, i + 2), 16);
    return n > 0 ? n : null;
  }
  return null;
}

/** Virtual and remote adapters that aren't graphics cards at all. */
const NOT_A_CARD = /^microsoft (basic|remote|hyper-v)|indirect display|virtual display|parsec|meta virtual|spacedesk|citrix|vmware svga|virtualbox/i;

export function windowsGpus(names: string, qwords: string, dwords: string): GpuInfo[] {
  const desc = parseRegQuery(names, 'DriverDesc');
  const q = parseRegQuery(qwords, 'HardwareInformation.qwMemorySize');
  const d = parseRegQuery(dwords, 'HardwareInformation.MemorySize');
  const out: GpuInfo[] = [];
  for (const [key, v] of desc) {
    const name = v.data;
    if (!name || NOT_A_CARD.test(name)) continue;
    out.push(fromName(name, regBytes(q.get(key)) ?? regBytes(d.get(key)), 'registry'));
  }
  return out;
}

// ---- Linux sysfs --------------------------------------------------------------------------------

const PCI_VENDOR: Record<string, GpuInfo['vendor']> = { '0x10de': 'nvidia', '0x1002': 'amd', '0x8086': 'intel' };

async function linuxGpus(d: HardwareDeps, notes: string[]): Promise<GpuInfo[]> {
  let cards: string[];
  try {
    cards = (await d.readdir('/sys/class/drm')).filter((c) => /^card\d+$/.test(c)).sort();
  } catch {
    notes.push("Couldn't read /sys/class/drm, so graphics cards other than NVIDIA weren't checked.");
    return [];
  }
  const out: GpuInfo[] = [];
  for (const card of cards) {
    const dir = `/sys/class/drm/${card}/device`;
    const vendorId = (await d.readFile(`${dir}/vendor`).catch(() => '')).trim().toLowerCase();
    const vendor = PCI_VENDOR[vendorId];
    if (!vendor) continue;
    const vram = Number((await d.readFile(`${dir}/mem_info_vram_total`).catch(() => '')).trim());
    const product = (await d.readFile(`${dir}/product_name`).catch(() => '')).trim();
    const name = product || (vendor === 'amd' ? 'AMD graphics card' : vendor === 'intel' ? 'Intel graphics' : 'NVIDIA graphics card');
    out.push({ ...fromName(name, Number.isFinite(vram) && vram > 0 ? vram : null, 'sysfs'), vendor });
  }
  return out;
}

// ---- the check ----------------------------------------------------------------------------------

/** Best first: usable by Ollama, then dedicated, then the most memory. */
export function sortGpus(gpus: GpuInfo[]): GpuInfo[] {
  const rank = { yes: 0, unknown: 1, no: 2 } as const;
  return [...gpus].sort((a, b) => rank[a.ollama] - rank[b.ollama] || Number(a.integrated) - Number(b.integrated) || (b.memoryBytes ?? 0) - (a.memoryBytes ?? 0));
}

/** The card a model would run on: the best one Ollama can (or may) use, never a built-in one. */
export function primaryGpu(info: Pick<HardwareInfo, 'gpus'>): GpuInfo | null {
  return info.gpus.find((g) => g.ollama !== 'no' && !g.integrated) ?? null;
}

async function nvidia(d: HardwareDeps, notes: string[]): Promise<GpuInfo[]> {
  const candidates = d.platform === 'win32' ? [path.win32.join(d.env['SystemRoot'] || 'C:\\Windows', 'System32', 'nvidia-smi.exe'), 'nvidia-smi'] : ['nvidia-smi'];
  for (const cmd of candidates) {
    try {
      return parseNvidiaSmi(await d.run(cmd, NVIDIA_SMI_ARGS));
    } catch {
      // try the next place
    }
  }
  if (d.platform !== 'darwin') notes.push("nvidia-smi isn't installed or didn't answer (normal without an NVIDIA card).");
  return [];
}

async function freeDisk(d: HardwareDeps, notes: string[]): Promise<HardwareInfo['disk']> {
  const P = d.platform === 'win32' ? path.win32 : path.posix;
  let dir = ollamaModelsDir(d.env, d.platform);
  // The models folder may not exist yet: measure the nearest folder that does (same drive).
  for (let i = 0; i < 8; i++) {
    try {
      const s = await d.statfs(dir);
      return { path: dir, freeBytes: Number(BigInt(s.bavail) * BigInt(s.bsize)) };
    } catch {
      const up = P.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  notes.push("Couldn't read the free disk space where models would be kept.");
  return null;
}

export async function checkHardware(d: HardwareDeps = defaultHardwareDeps()): Promise<HardwareInfo> {
  const notes: string[] = [];
  const cpus = d.cpus();
  const ramBytes = d.totalmem();
  const osName: HardwareInfo['os'] = d.platform === 'win32' || d.platform === 'darwin' || d.platform === 'linux' ? d.platform : 'other';
  let gpus: GpuInfo[] = [];

  if (d.platform === 'darwin') {
    if (d.arch === 'arm64') {
      const chip = cpus[0]?.model?.trim() || 'Apple silicon';
      gpus.push({
        vendor: 'apple',
        name: `${chip} graphics`,
        memoryBytes: ramBytes,
        sharedMemory: true,
        integrated: false,
        ollama: 'yes',
        ollamaWhy: null,
        computeCapability: null,
        driverVersion: null,
        source: 'os',
      });
    } else {
      notes.push('On Intel Macs, Ollama runs models on the processor and RAM, not the graphics card.');
    }
  } else {
    const nv = await nvidia(d, notes);
    gpus.push(...nv);
    let others: GpuInfo[] = [];
    if (d.platform === 'win32') {
      const reg = path.win32.join(d.env['SystemRoot'] || 'C:\\Windows', 'System32', 'reg.exe');
      const query = (value: string) => d.run(reg, ['query', DISPLAY_CLASS_KEY, '/s', '/v', value]).catch(() => '');
      const [names, qwords, dwords] = await Promise.all([query('DriverDesc'), query('HardwareInformation.qwMemorySize'), query('HardwareInformation.MemorySize')]);
      if (!names) notes.push("Couldn't read the graphics adapters from the registry.");
      others = windowsGpus(names, qwords, dwords);
    } else if (d.platform === 'linux') {
      others = await linuxGpus(d, notes);
    }
    // nvidia-smi knows NVIDIA cards best: keep the other source's NVIDIA entries only when it didn't answer.
    gpus.push(...(nv.length ? others.filter((g) => g.vendor !== 'nvidia') : others));
  }

  gpus = sortGpus(gpus);
  if (!gpus.some((g) => g.ollama !== 'no' && !g.integrated) && d.platform !== 'darwin') {
    notes.push('No graphics card Ollama can use was found: a model would run on the processor and RAM (slower).');
  }
  return {
    os: osName,
    arch: d.arch,
    cpu: { model: cpus[0]?.model?.trim() || 'unknown', cores: cpus.length },
    ramBytes,
    gpus,
    disk: await freeDisk(d, notes),
    notes,
    checkedAt: d.now(),
  };
}

/** One line in plain words, e.g. "NVIDIA GeForce RTX 4070 Laptop GPU with 8 GB, 31 GB RAM, 412 GB free". */
export function hardwareSummary(info: HardwareInfo): string {
  const gb = (b: number): string => `${Math.round(b / GIB)} GB`;
  const g = primaryGpu(info);
  const gpu = g
    ? g.sharedMemory
      ? `${g.name} (shares ${gb(g.memoryBytes ?? info.ramBytes)} with the system)`
      : `${g.name}${g.memoryBytes ? ` with ${gb(g.memoryBytes)}` : ''}`
    : 'no graphics card Ollama can use';
  const parts = [gpu];
  if (!g?.sharedMemory) parts.push(`${gb(info.ramBytes)} RAM`);
  if (info.disk) parts.push(`${gb(info.disk.freeBytes)} free`);
  return parts.join(', ');
}
