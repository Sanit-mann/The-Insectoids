import type { LocalModelEntry, ModelPick } from './models';

/**
 * Judging a local model's check (Phase 5 A4): plain code, no AI. The desktop side runs the requests against Ollama
 * and hands the numbers and answers here.
 */

/** Below this, writing feels stuck for agent work (Flint 40B wrote 30–40 a second on the development PC). */
export const MIN_TOKENS_PER_SECOND = 8;
/** Below this, reading an agent's few-thousand-word prompt takes minutes (Flint 40B read about 300 a second). */
export const MIN_PROMPT_TOKENS_PER_SECOND = 60;

/** The app's own copy of a model, with its context length set: "flint:40b" → "insectoids-flint-40b". */
export function copyName(model: string): string {
  return `insectoids-${model.replace(/:latest$/, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
}

/** Ollama's names come with or without ":latest". */
export function sameModelName(a: string, b: string): boolean {
  const norm = (s: string): string => (s.includes(':') ? s : `${s}:latest`).toLowerCase();
  return norm(a) === norm(b);
}

export interface SpeedNumbers {
  /** Ollama's counts and nanosecond durations from a finished /api/chat. */
  evalCount: number;
  evalDurationNs: number;
  promptEvalCount: number;
  promptEvalDurationNs: number;
  loadDurationNs: number;
}

export interface Speed {
  tokensPerSecond: number;
  promptTokensPerSecond: number;
  loadSeconds: number;
}

const perSecond = (count: number, ns: number): number => (ns > 0 ? count / (ns / 1e9) : 0);
const round1 = (n: number): number => Math.round(n * 10) / 10;

export function speedOf(n: SpeedNumbers): Speed {
  return {
    tokensPerSecond: round1(perSecond(n.evalCount, n.evalDurationNs)),
    promptTokensPerSecond: round1(perSecond(n.promptEvalCount, n.promptEvalDurationNs)),
    loadSeconds: round1(n.loadDurationNs / 1e9),
  };
}

/** Fast enough for the hive's light work? With the reason in words when not. */
export function judgeSpeed(s: Speed): { ok: boolean; why: string | null } {
  if (s.tokensPerSecond < MIN_TOKENS_PER_SECOND) {
    return { ok: false, why: `It writes about ${s.tokensPerSecond} words a second on this computer; the hive needs at least ${MIN_TOKENS_PER_SECOND}.` };
  }
  if (s.promptTokensPerSecond < MIN_PROMPT_TOKENS_PER_SECOND) {
    return { ok: false, why: `It reads about ${s.promptTokensPerSecond} words a second on this computer; the hive needs at least ${MIN_PROMPT_TOKENS_PER_SECOND}.` };
  }
  return { ok: true, why: null };
}

/** The check's tool: add two whole numbers. */
export const CHECK_TOOL = {
  type: 'function',
  function: {
    name: 'add_numbers',
    description: 'Add two whole numbers and return the sum.',
    parameters: {
      type: 'object',
      properties: { a: { type: 'integer', description: 'The first number' }, b: { type: 'integer', description: 'The second number' } },
      required: ['a', 'b'],
    },
  },
} as const;
export const CHECK_TOOL_PROMPT = 'Use the add_numbers tool to add 17 and 25. Call the tool; do not answer in text.';

/** Did the model call add_numbers with 17 and 25? Arguments may come as numbers, numeric strings, or a JSON string. */
export function judgeToolCall(message: unknown): { ok: boolean; why: string | null } {
  const calls = (message as { tool_calls?: unknown } | null)?.tool_calls;
  if (!Array.isArray(calls) || calls.length === 0) return { ok: false, why: 'It answered in text instead of calling the tool, so the hive could not use it.' };
  const fn = (calls[0] as { function?: { name?: unknown; arguments?: unknown } }).function;
  if (fn?.name !== CHECK_TOOL.function.name) return { ok: false, why: `It called a tool that doesn't exist (${String(fn?.name ?? 'none')}).` };
  let args = fn.arguments;
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args) as unknown;
    } catch {
      return { ok: false, why: "Its tool call's arguments weren't readable." };
    }
  }
  const a = Number((args as { a?: unknown } | null)?.a);
  const b = Number((args as { b?: unknown } | null)?.b);
  const pair = [a, b].sort((x, y) => x - y);
  if (pair[0] !== 17 || pair[1] !== 25) return { ok: false, why: `It called the tool with the wrong numbers (${Number.isFinite(a) ? a : '?'} and ${Number.isFinite(b) ? b : '?'} instead of 17 and 25).` };
  return { ok: true, why: null };
}

/**
 * The speed test's prompt: about 1,500 words to read (so reading speed means something) and a short answer to write.
 * Plain made-up text, the same every time.
 */
export function speedPrompt(): string {
  const lines: string[] = [];
  for (let i = 1; i <= 110; i++) lines.push(`Record ${i}: the Scout noted that shelf ${i % 7} holds ${(i * 37) % 101} notes about task ${(i * 13) % 50}.`);
  return `${lines.join('\n')}\n\nList the numbers from 1 to 40, one per line, each followed by the word "done". Nothing else.`;
}

/**
 * The warm-up before the speed test: as long as the speed test's prompt but different text (so Ollama's prompt cache
 * can't make the speed test look faster), with a one-word answer. The first long prompt after a fresh load reads
 * several times slower than every later one (measured on the development PC: Flint 40B read 70 words a second right
 * after loading and 415–468 from then on), so the speed test measures the second.
 */
export function warmUpPrompt(): string {
  const lines: string[] = [];
  for (let i = 1; i <= 110; i++) lines.push(`Item ${i}: the Tester logged that case ${i % 9} took ${(i * 41) % 97} ms on branch ${(i * 7) % 30}.`);
  return `${lines.join('\n')}\n\nHow many items are there? Answer with one number.`;
}

/** The next model down from `model` among what fits this computer (smaller in memory), or null. */
export function nextSmaller(pick: Pick<ModelPick, 'options'>, model: string): LocalModelEntry | null {
  const current = pick.options.find((o) => o.entry.id === model)?.entry;
  if (!current) return null;
  return pick.options.find((o) => o.entry.id !== model && o.entry.memoryBytes < current.memoryBytes)?.entry ?? null;
}

/** Share on the graphics card from /api/ps's `size` and `size_vram`. */
export function gpuShareOf(size: number, sizeVram: number): number {
  if (!(size > 0)) return 0;
  return Math.min(1, Math.max(0, Math.round((sizeVram / size) * 100) / 100));
}
