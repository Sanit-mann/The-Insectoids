import { type HardwareInfo, primaryGpu } from '@insectoids/shared';

/**
 * The local model table (Phase 5 A2; Onboarding 08-D9): the models the app may set up for the user, and how to pick
 * one for this computer's hardware (A1). Plain code, no AI, nothing fetched.
 *
 * Rules for the table:
 * - Only open-licence models that report the `tools` capability (the hive's insects call tools).
 * - Only models listed at least 14 days ago (the supply-chain rule); newer ones wait, with the date they qualify.
 * - `memoryBytes` is what Ollama holds in memory at the entry's context length. Measured on a real computer when
 *   `checked` says so; otherwise estimated as download + KV cache (2 × layers × KV heads × head size × context × 2
 *   bytes) + about 0.5 GB, and marked untested.
 * - `rank` orders expected quality on agent coding work (makers' own benchmark claims, then our own runs).
 *
 * How a pick is made: the best-ranked model that fits, preferring nothing else. "Fits" means:
 * - on the graphics card: its memory fits what Ollama really uses of the card (it keeps about 1.5 GB plus 10% free:
 *   on this PC's 8 GB card it placed 5.9 GB);
 * - split with RAM: a mixture-of-experts model (few parameters work on each word, so it stays quick) whose rest fits
 *   the RAM left after the system's share; a dense model only when at least 75% of it stays on the graphics card;
 * - on the processor only (no usable graphics card): small models only;
 * - Apple silicon: the share of the one memory macOS lets graphics use (about two thirds);
 * - and the download, plus 2 GB, fits the free disk space (plus Ollama itself when it still has to be fetched).
 */

const GIB = 1024 ** 3;

export interface LocalModelEntry {
  /** The Ollama name and tag, e.g. "flint:40b". */
  id: string;
  label: string;
  maker: string;
  /** SPDX licence id. */
  licence: string;
  downloadBytes: number;
  /** Memory held at `contextLength` (see the header). */
  memoryBytes: number;
  contextLength: number;
  design: 'dense' | 'moe';
  /** For mixture-of-experts: the parameters that work on each word, e.g. "2.5B of 40B". */
  active: string | null;
  /** Fine on the processor alone (no graphics card): small enough to answer at a usable speed. */
  cpuOk: boolean;
  /** Higher is better on agent coding work. */
  rank: number;
  /** The hive's tier of work it may take (B1): light = Scout, Ask the Brain, low-priority cards; standard adds normal-priority cards. */
  tier: 'light' | 'standard';
  /** When Ollama first listed it (YYYY-MM-DD; approximate when Ollama only says "3 weeks ago"). */
  listedOn: string;
  /** Checked by a person on a real computer (memory measured, tools seen in /api/show, a real answer). */
  checked: boolean;
  /** What was checked, or what still needs checking. */
  note: string;
  /** Ollama's model id (first 12 characters of its digest) from a checked pull, to compare after pulling (A4). */
  digest: string | null;
}

/**
 * The first table (decided 2026-11-15). Measurements were first made on an RTX 4070 Laptop (8 GB) with 31 GB RAM, and
 * on 2026-12-01 again for Flint 40B and Qwen3 8B on an RTX 4080 Laptop (12 GB) with 32 GB RAM (see each note).
 */
export const LOCAL_MODELS: readonly LocalModelEntry[] = [
  {
    id: 'flint:40b',
    label: 'Flint 40B',
    maker: 'Recursive',
    licence: 'Apache-2.0',
    downloadBytes: 23 * GIB,
    memoryBytes: 21.6 * GIB,
    contextLength: 32_768,
    design: 'moe',
    active: '2.5B of 40B',
    cpuOk: false,
    rank: 90,
    tier: 'standard',
    listedOn: '2026-10-25',
    checked: true,
    note: 'Checked 2026-11-15: 21.6 GB at 16K and 32K context, 74% RAM / 26% graphics card on an 8 GB card, 30–40 words a second, tools listed, correct code. Checked 2026-12-01 on a 12 GB RTX 4080 Laptop with 32 GB RAM: same build, 21.6 GB at 32K, 41% on the card, 47–50 words a second written, about 510 read, a 21 s load, tool call right.',
    digest: '9543f736310d',
  },
  {
    id: 'mimo-v2.6:9b',
    label: 'MiMo V2.6 9B',
    maker: 'Xiaomi',
    licence: 'MIT',
    downloadBytes: 6.6 * GIB,
    memoryBytes: 8.5 * GIB,
    contextLength: 16_384,
    design: 'dense',
    active: null,
    cpuOk: false,
    rank: 70,
    tier: 'light',
    listedOn: '2026-11-08',
    checked: false,
    note: 'Untested; memory estimated. Its maker reports 61.1 on SWE-bench Verified.',
    digest: null,
  },
  {
    id: 'qwen3-coder:30b',
    label: 'Qwen3 Coder 30B',
    maker: 'Alibaba Qwen',
    licence: 'Apache-2.0',
    downloadBytes: 19 * GIB,
    memoryBytes: 22.7 * GIB,
    contextLength: 32_768,
    design: 'moe',
    active: '3B of 30B',
    cpuOk: false,
    rank: 65,
    tier: 'standard',
    listedOn: '2025-07-31',
    checked: false,
    note: 'Untested here; memory estimated (48 layers, 4 KV heads).',
    digest: null,
  },
  {
    id: 'devstral:24b',
    label: 'Devstral 24B',
    maker: 'Mistral AI',
    licence: 'Apache-2.0',
    downloadBytes: 14 * GIB,
    memoryBytes: 20 * GIB,
    contextLength: 32_768,
    design: 'dense',
    active: null,
    cpuOk: false,
    rank: 60,
    tier: 'standard',
    listedOn: '2025-05-21',
    checked: false,
    note: 'Untested here; memory estimated (40 layers, 8 KV heads). 46.8 on SWE-bench Verified.',
    digest: null,
  },
  {
    id: 'qwen3:8b',
    label: 'Qwen3 8B',
    maker: 'Alibaba Qwen',
    licence: 'Apache-2.0',
    downloadBytes: 5.2 * GIB,
    memoryBytes: 7.3 * GIB,
    contextLength: 16_384,
    design: 'dense',
    active: null,
    cpuOk: false,
    rank: 40,
    tier: 'light',
    listedOn: '2025-04-29',
    checked: true,
    note: 'Checked 2026-11-15: 7.3 GB at 16K context (80% on an 8 GB card), 9.6 GB at 32K; tools listed. Used in the Phase 2 demo. Checked 2026-12-01 on a 12 GB RTX 4080 Laptop: same build, 7.0 GB at 16K all on the card, 55–57 words a second written, about 3,000 read, tool call right; a real OpenCode card through the hive tools passed.',
    digest: '500a1f067a9f',
  },
  {
    id: 'qwen3:4b',
    label: 'Qwen3 4B',
    maker: 'Alibaba Qwen',
    licence: 'Apache-2.0',
    downloadBytes: 2.5 * GIB,
    memoryBytes: 5 * GIB,
    contextLength: 16_384,
    design: 'dense',
    active: null,
    cpuOk: true,
    rank: 20,
    tier: 'light',
    listedOn: '2025-04-29',
    checked: false,
    note: 'Untested; memory estimated. Small enough for a computer with no usable graphics card.',
    digest: null,
  },
];

/** The supply-chain rule: a model qualifies 14 days after Ollama listed it. */
export const MODEL_MIN_AGE_DAYS = 14;
/** Free disk kept after a download. */
export const DISK_HEADROOM_BYTES = 2 * GIB;
/**
 * Ollama itself when the app still has to fetch it: the space it takes once unpacked (the Windows portable build with
 * NVIDIA libraries: a 1.6 GB download, about 3.4 GB unpacked; see apps/desktop/src/main/ollama/release.ts).
 */
export const OLLAMA_INSTALLED_BYTES = 3.4e9;

export type Placement = 'gpu' | 'split' | 'cpu' | 'shared';

export interface ModelOption {
  entry: LocalModelEntry;
  placement: Placement;
  /** Share of the model on the graphics card (0–1); 1 on Apple silicon (one shared memory), 0 on the processor. */
  gpuShare: number;
  /** One line in plain words: why it fits. */
  reason: string;
}

export interface ModelPick {
  /** The best-ranked model that fits; null when none does (`why` says why). */
  pick: ModelOption | null;
  /** The next one down that fits, offered when the pick turns out too slow (A4). */
  fallback: ModelOption | null;
  /** Everything that fits, best first (for "pick a different one"). */
  options: ModelOption[];
  /** Models that would fit but are too new: they qualify on `availableOn`. */
  waiting: { entry: LocalModelEntry; availableOn: string }[];
  why: string | null;
}

const gb = (b: number): string => `${Math.round(b / GIB)} GB`;

/** What Ollama really uses of a graphics card: it keeps about 1.5 GB plus 10% free (5.9 of 8 GB measured). */
export function usableGpuBytes(cardBytes: number): number {
  return Math.max(0, cardBytes * 0.9 - 1.5 * GIB);
}

/** RAM left for a model after the system and the app: at least 6 GB, or a quarter of it, stays free. */
export function usableRamBytes(ramBytes: number): number {
  return Math.max(0, ramBytes - Math.max(6 * GIB, ramBytes / 4));
}

/** Apple silicon: macOS lets graphics use about two thirds of the one shared memory. */
export function appleGpuBytes(ramBytes: number): number {
  return ramBytes * (ramBytes > 36 * GIB ? 0.75 : 0.66);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Where and how a model would run on this hardware, or null when it doesn't fit. */
export function placeModel(e: LocalModelEntry, hw: HardwareInfo): Omit<ModelOption, 'reason'> | null {
  const gpu = primaryGpu(hw);
  if (gpu?.sharedMemory) {
    return e.memoryBytes <= appleGpuBytes(gpu.memoryBytes ?? hw.ramBytes) ? { entry: e, placement: 'shared', gpuShare: 1 } : null;
  }
  const ram = usableRamBytes(hw.ramBytes);
  const card = gpu && gpu.ollama === 'yes' && gpu.memoryBytes ? usableGpuBytes(gpu.memoryBytes) : 0;
  if (card > 0) {
    if (e.memoryBytes <= card) return { entry: e, placement: 'gpu', gpuShare: 1 };
    const share = card / e.memoryBytes;
    const rest = e.memoryBytes - card;
    if (rest <= ram && (e.design === 'moe' || share >= 0.75)) return { entry: e, placement: 'split', gpuShare: share };
    return null;
  }
  return e.cpuOk && e.memoryBytes <= ram ? { entry: e, placement: 'cpu', gpuShare: 0 } : null;
}

function reasonFor(o: Omit<ModelOption, 'reason'>, hw: HardwareInfo): string {
  const gpu = primaryGpu(hw);
  const e = o.entry;
  const uses = `about ${gb(e.memoryBytes)} in use`;
  switch (o.placement) {
    case 'shared':
      return `Fits the ${gb(gpu?.memoryBytes ?? hw.ramBytes)} your ${gpu?.name ?? 'Mac'} shares with the system: ${uses}.`;
    case 'gpu':
      return `Fits on your ${gpu!.name} (${gb(gpu!.memoryBytes!)}): ${uses}, all on the graphics card, so it's quick.`;
    case 'split': {
      const pct = Math.round(o.gpuShare * 100);
      const why = e.design === 'moe' ? `a mixture-of-experts model (${e.active} work on each word), so it stays quick` : 'most of it stays on the graphics card';
      return `Fits your ${gpu!.name} (${gb(gpu!.memoryBytes!)}) and ${gb(hw.ramBytes)} RAM together: ${uses}, ${pct}% on the graphics card and the rest in RAM; ${why}.`;
    }
    case 'cpu':
      return `Runs on your processor and ${gb(hw.ramBytes)} RAM (${uses}); no graphics card Ollama can use was found, so answers are slower.`;
  }
}

export interface PickOptions {
  /** Today (YYYY-MM-DD) for the 14-day rule. */
  today: string;
  /** Ollama still has to be fetched: its download counts against the disk space too. */
  ollamaMissing?: boolean;
  table?: readonly LocalModelEntry[];
}

/** The model to set up for this computer, a smaller fallback, and every other option, with reasons. */
export function pickLocalModel(hw: HardwareInfo, o: PickOptions): ModelPick {
  const table = [...(o.table ?? LOCAL_MODELS)].sort((a, b) => b.rank - a.rank);
  const extra = (o.ollamaMissing ? OLLAMA_INSTALLED_BYTES : 0) + DISK_HEADROOM_BYTES;
  const options: ModelOption[] = [];
  const waiting: ModelPick['waiting'] = [];
  let tooBigForDisk: LocalModelEntry | null = null;
  for (const e of table) {
    const placed = placeModel(e, hw);
    if (!placed) continue;
    const availableOn = addDays(e.listedOn, MODEL_MIN_AGE_DAYS);
    if (availableOn > o.today) {
      waiting.push({ entry: e, availableOn });
      continue;
    }
    if (hw.disk && e.downloadBytes + extra > hw.disk.freeBytes) {
      tooBigForDisk ??= e;
      continue;
    }
    options.push({ ...placed, reason: reasonFor(placed, hw) });
  }
  const pick = options[0] ?? null;
  // The fallback is smaller (in memory) than the pick: it's offered when the pick is too slow.
  const fallback = pick ? (options.find((x) => x !== pick && x.entry.memoryBytes < pick.entry.memoryBytes) ?? null) : null;
  let why: string | null = null;
  if (!pick) {
    why = tooBigForDisk
      ? `Not enough free disk space: ${tooBigForDisk.label} needs about ${gb(tooBigForDisk.downloadBytes + extra)} and ${gb(hw.disk!.freeBytes)} is free.`
      : waiting.length
        ? `The model that fits this computer is too new to set up yet: ${waiting[0]!.entry.label} qualifies on ${waiting[0]!.availableOn}.`
        : primaryGpu(hw)
          ? `None of the app's models fits this computer's graphics card and ${gb(hw.ramBytes)} RAM.`
          : `No graphics card Ollama can use was found, and ${gb(hw.ramBytes)} RAM is too little for even the smallest model.`;
  }
  return { pick, fallback, options, waiting, why };
}
