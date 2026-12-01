import { z } from 'zod';
import { OllamaStateSchema } from './ollama-api';

/**
 * The local model, pulled and checked (Phase 5 A4; Onboarding 08-D9). Once Ollama runs (A3), the model the table
 * picked for this computer (A2) is pulled with the user's yes, must report the `tools` capability, gets the app's own
 * copy with the context length set for this computer (OpenAI-style calls can't set it), and must pass a short check:
 * a speed test and one real tool call. `/api/ps` then shows how it is split between graphics card and RAM.
 *
 * - **Too slow:** it stays (it works), and the next smaller model from the table is offered.
 * - **Failing** (no tools, a wrong tool call, an error): said in words, and nothing half-done is kept: the app's copy
 *   is removed, and so is the model when this setup pulled it (a model the user already had is never removed).
 * - **Cancelled:** the app's copy is removed; a finished pull is kept (Ollama resumes or cleans up an unfinished one).
 *
 * Settings and setup show this in A5; there the result becomes the Ollama provider.
 */

export const LocalModelStatusSchema = z.enum(['idle', 'pulling', 'checking', 'testing', 'ready', 'too-slow', 'failed', 'cancelled']);
export type LocalModelStatus = z.infer<typeof LocalModelStatusSchema>;

/** What the check measured. */
export const LocalModelCheckSchema = z.object({
  /** Words (tokens) written per second. */
  tokensPerSecond: z.number().nonnegative(),
  /** Words (tokens) read per second (the prompt). */
  promptTokensPerSecond: z.number().nonnegative(),
  /** Seconds to load the model into memory the first time. */
  loadSeconds: z.number().nonnegative(),
  /** The tool call came back right. */
  toolCall: z.boolean(),
  /** Bytes in memory and the share on the graphics card (0–1), from /api/ps; null when it wasn't loaded. */
  memoryBytes: z.number().int().nonnegative().nullable(),
  gpuShare: z.number().min(0).max(1).nullable(),
});
export type LocalModelCheck = z.infer<typeof LocalModelCheckSchema>;

export const LocalModelResultSchema = z.object({
  /** The table's model, e.g. "flint:40b". */
  model: z.string(),
  /** The app's own copy with its context length, e.g. "insectoids-flint-40b". The hive uses this name. */
  copy: z.string(),
  contextLength: z.number().int().positive(),
  /** Ollama's id for the pulled model (first 12 characters of its digest). */
  digest: z.string(),
  /** It is the exact build a person checked (the table's digest), or the table has none to compare. */
  sameAsChecked: z.boolean().nullable(),
  capabilities: z.array(z.string()),
  check: LocalModelCheckSchema,
});
export type LocalModelResult = z.infer<typeof LocalModelResultSchema>;

/** A model offered instead (the next smaller one from the table). */
export const LocalModelFallbackSchema = z.object({ model: z.string(), label: z.string(), downloadBytes: z.number().int().nonnegative(), licence: z.string() });
export type LocalModelFallback = z.infer<typeof LocalModelFallbackSchema>;

export const LocalModelStateSchema = z.object({
  status: LocalModelStatusSchema,
  /** The model being set up or last set up. */
  model: z.string().nullable(),
  /** While pulling: bytes so far of the total (all layers). */
  progress: z.object({ completed: z.number().nonnegative(), total: z.number().nonnegative() }).nullable(),
  /** Set when the check finished (ready or too slow). */
  result: LocalModelResultSchema.nullable(),
  /** Offered when the model is too slow or failed and a smaller one fits. */
  fallback: LocalModelFallbackSchema.nullable(),
  /** The state in plain words, with what to do next. */
  message: z.string(),
});
export type LocalModelState = z.infer<typeof LocalModelStateSchema>;

// ---- Settings → Local model and the setup offer (Phase 5 A5) -------------------------------------

/** A model from the app's table that fits this computer, as the offer shows it. */
export const LocalModelOptionSchema = z.object({
  model: z.string(),
  label: z.string(),
  maker: z.string(),
  licence: z.string(),
  downloadBytes: z.number().int().nonnegative(),
  /** What it holds in memory at its context length. */
  memoryBytes: z.number().int().nonnegative(),
  contextLength: z.number().int().positive(),
  placement: z.enum(['gpu', 'split', 'cpu', 'shared']),
  gpuShare: z.number().min(0).max(1),
  /** Why it fits, in plain words. */
  reason: z.string(),
  /** Checked by a person on a real computer (else "untested"). */
  checked: z.boolean(),
  /** Already in Ollama: nothing to download. */
  installed: z.boolean(),
});
export type LocalModelOption = z.infer<typeof LocalModelOptionSchema>;

/** A model in Ollama, for "remove a model". */
export const InstalledModelSchema = z.object({
  name: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  /** The app's own copy (insectoids-…): it shares the model's files, so it takes almost no space of its own. */
  appCopy: z.boolean(),
  /** The hive uses it (the current local model or its copy). */
  inUse: z.boolean(),
});
export type InstalledModel = z.infer<typeof InstalledModelSchema>;

export const LocalModelOverviewSchema = z.object({
  /** Ollama: running, stopped, missing (with the offer to fetch it), … */
  ollama: OllamaStateSchema,
  /** One line about this computer ("NVIDIA GeForce RTX 4080 Laptop GPU with 12 GB, 32 GB RAM, 716 GB free"), and what couldn't be read. */
  hardware: z.object({ summary: z.string(), notes: z.array(z.string()) }).nullable(),
  /** The pick for this computer (the first option) and the smaller fallback, by model name. */
  pick: z.string().nullable(),
  fallback: z.string().nullable(),
  options: z.array(LocalModelOptionSchema),
  /** Models that would fit but are too new for the 14-day rule. */
  waiting: z.array(z.object({ model: z.string(), label: z.string(), availableOn: z.string() })),
  /** Why nothing fits, when nothing does. */
  why: z.string().nullable(),
  /** The local model the hive uses now (Settings → Local model set it up), with its last check. */
  current: z.object({ result: LocalModelResultSchema, checkedAt: z.number(), enabled: z.boolean() }).nullable(),
  /** Models in Ollama (empty when it isn't running). */
  installed: z.array(InstalledModelSchema),
  /** Loaded right now (Ollama's /api/ps): memory and the share on the graphics card. */
  loaded: z.array(z.object({ name: z.string(), memoryBytes: z.number().int().nonnegative(), gpuShare: z.number().min(0).max(1) })),
  setup: LocalModelStateSchema,
  /** OpenCode, the engine that runs local models: its state on the Engines card ('ready', 'missing', …) and words. */
  opencode: z.object({ state: z.string(), message: z.string() }).nullable(),
});
export type LocalModelOverview = z.infer<typeof LocalModelOverviewSchema>;

export const LocalModelResultMessageSchema = z.union([z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), error: z.string() })]);
export type LocalModelResultMessage = z.infer<typeof LocalModelResultMessageSchema>;

/** Ollama's model names: library name, optional namespace and tag. Nothing a shell or a path would read. */
export const OllamaModelNameSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)?(:[a-z0-9][a-z0-9._-]*)?$/i).max(120);

/** e2e only (INSECTOIDS_E2E=1): the computer to pretend this is (a HardwareInfo as JSON), instead of this one. */
export const E2E_HARDWARE_ENV = 'INSECTOIDS_E2E_HARDWARE';

export const LOCAL_MODEL_IPC = {
  overview: 'local-model:overview',
  /** Looks again: hardware, Ollama, the models in it. */
  recheck: 'local-model:recheck',
  /**
   * Sets up a model from the offer (the user said yes to its name, size and licence, and to Ollama's when it is
   * missing): fetches Ollama if needed, pulls and checks the model, and makes it the local model provider.
   */
  setup: 'local-model:setup',
  cancel: 'local-model:cancel',
  /** Removes a model from Ollama (the user saw its size). The current model's provider goes with it. */
  remove: 'local-model:remove',
  /** main -> renderer: the overview changed (payload: LocalModelOverview). */
  changed: 'local-model:changed',
} as const;

/** `window.insectoids.localModel`. */
export interface LocalModelApi {
  overview(): Promise<LocalModelOverview>;
  recheck(): Promise<LocalModelOverview>;
  setup(model: string): Promise<LocalModelOverview>;
  cancel(): Promise<LocalModelOverview>;
  remove(name: string): Promise<LocalModelResultMessage>;
  onChanged(listener: (o: LocalModelOverview) => void): () => void;
}
