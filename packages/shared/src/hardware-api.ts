import { z } from 'zod';

/**
 * What this computer can run (Phase 5 A1; Onboarding 08-D9). Read with plain code: programs that are already there
 * (`nvidia-smi`, `reg`, `sysctl`) started without a shell, the operating system's own files, and Node's `os` and
 * `fs.statfs`. Nothing about it leaves the computer. Every source is optional: what couldn't be read is said in
 * `notes`, in plain words, and the rest still counts.
 *
 * The model table (A2) picks a local model from this; Settings → Local model (A5) shows it.
 */

/** Can Ollama run models on this graphics card? `unknown` when the facts that decide it couldn't be read. */
export const GpuOllamaSchema = z.enum(['yes', 'no', 'unknown']);

export const GpuInfoSchema = z.object({
  vendor: z.enum(['nvidia', 'amd', 'apple', 'intel', 'other']),
  name: z.string(),
  /** Its own graphics memory in bytes; for Apple silicon, the memory it shares with the system. Null when unknown. */
  memoryBytes: z.number().int().nonnegative().nullable(),
  /** Apple silicon: graphics and system share one memory (`memoryBytes` is all of it). */
  sharedMemory: z.boolean(),
  /** Built into the processor (e.g. AMD Radeon Graphics, Intel UHD): small, shared memory; not used for models. */
  integrated: z.boolean(),
  ollama: GpuOllamaSchema,
  /** Why `ollama` is no or unknown, in plain words; null when yes. */
  ollamaWhy: z.string().nullable(),
  /** NVIDIA only: CUDA compute capability (e.g. "8.9") and driver version, when known. */
  computeCapability: z.string().nullable(),
  driverVersion: z.string().nullable(),
  /** Where the facts came from, for support: e.g. "nvidia-smi", "registry", "sysfs", "sysctl". */
  source: z.string(),
});
export type GpuInfo = z.infer<typeof GpuInfoSchema>;

export const HardwareInfoSchema = z.object({
  os: z.enum(['win32', 'darwin', 'linux', 'other']),
  /** CPU type as Node reports it: x64, arm64, … */
  arch: z.string(),
  cpu: z.object({ model: z.string(), cores: z.number().int().nonnegative() }),
  ramBytes: z.number().int().nonnegative(),
  /** Every graphics adapter found, best first: usable by Ollama, then dedicated, then the most memory. */
  gpus: z.array(GpuInfoSchema),
  /** Free space where models would be kept (Ollama's usual folder, or its drive). Null when it couldn't be read. */
  disk: z.object({ path: z.string(), freeBytes: z.number().int().nonnegative() }).nullable(),
  /** What couldn't be read, in plain words (e.g. "nvidia-smi didn't answer, so NVIDIA cards are read from the registry"). */
  notes: z.array(z.string()),
  checkedAt: z.number(),
});
export type HardwareInfo = z.infer<typeof HardwareInfoSchema>;

/** The card a model would run on: the best one Ollama can (or may) use, never one built into the processor. */
export function primaryGpu(info: Pick<HardwareInfo, 'gpus'>): GpuInfo | null {
  return info.gpus.find((g) => g.ollama !== 'no' && !g.integrated) ?? null;
}
