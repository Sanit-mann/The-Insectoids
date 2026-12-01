import { z } from 'zod';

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
