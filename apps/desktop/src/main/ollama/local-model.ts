import {
  CHECK_TOOL,
  CHECK_TOOL_PROMPT,
  type LocalModelEntry,
  copyName,
  gpuShareOf,
  judgeSpeed,
  judgeToolCall,
  sameModelName,
  speedOf,
  speedPrompt,
  warmUpPrompt,
} from '@insectoids/harness';
import type { LocalModelCheck, LocalModelFallback, LocalModelResult, LocalModelState, OllamaState } from '@insectoids/shared';

/**
 * The local model, pulled and checked (Phase 5 A4), against Ollama's own HTTP API on loopback:
 * `/api/tags` (what's there, digests), `/api/pull` (streamed progress), `/api/show` (capabilities), `/api/create`
 * (the app's copy with `num_ctx`), `/api/chat` (the speed test and the tool call), `/api/ps` (graphics card / RAM
 * split) and `/api/delete` (only what this setup made). Runs only when called: the user said yes to the model first.
 */

export interface LocalModelDeps {
  /** Ollama's address, e.g. http://127.0.0.1:11434. */
  baseUrl: () => string;
  /** Starts the app's Ollama when needed; resolves to its state. */
  ensureRunning: () => Promise<OllamaState>;
  fetch: typeof fetch;
  onChange: (s: LocalModelState) => void;
  now: () => number;
  log?: (line: string) => void;
  /** A model's first load can take minutes (Flint 40B: ~30 s on the development PC); default 5 minutes. */
  chatTimeoutMs?: number;
  /** No pull progress for this long stops it (default 2 minutes). */
  pullStallMs?: number;
}

class SetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SetupError';
  }
}

interface ChatReply {
  message?: { content?: string; tool_calls?: unknown };
  eval_count?: number;
  eval_duration?: number;
  prompt_eval_count?: number;
  prompt_eval_duration?: number;
  load_duration?: number;
  error?: string;
}

const gb = (n: number): string => `${(n / 1024 ** 3).toFixed(1)} GB`;

/** Ollama's own error words turned into advice. */
export function explainOllamaError(model: string, error: string): string {
  if (/file does not exist|not found|manifest unknown/i.test(error)) return `Ollama's library has no model called ${model}.`;
  if (/no space left|not enough space|disk full/i.test(error)) return `There isn't enough free disk space to download ${model}. Free some space, then try again.`;
  if (/dial tcp|connection refused|no such host|timeout|i\/o timeout|TLS/i.test(error)) return `Ollama couldn't reach its library to download ${model}. Check the internet connection, then try again.`;
  if (/out of memory|cudaMalloc|failed to allocate|requires more system memory/i.test(error)) return `${model} doesn't fit in this computer's memory right now. Close other programs, or pick a smaller model.`;
  return `Ollama said: ${error.slice(0, 200)}`;
}

export class LocalModelSetup {
  readonly #d: LocalModelDeps;
  #state: LocalModelState = { status: 'idle', model: null, progress: null, result: null, fallback: null, message: 'No local model has been set up yet.' };
  #abort: AbortController | null = null;
  #busy: Promise<LocalModelState> | null = null;

  constructor(d: LocalModelDeps) {
    this.#d = d;
  }

  get state(): LocalModelState {
    return this.#state;
  }

  #set(patch: Partial<LocalModelState>): LocalModelState {
    this.#state = { ...this.#state, ...patch };
    this.#d.onChange(this.#state);
    return this.#state;
  }

  /** A setup refused before it started (the model doesn't fit, Ollama couldn't be fetched), said like any failure. */
  refuse(model: string, message: string, fallback: LocalModelFallback | null = null): LocalModelState {
    if (this.#busy) return this.#state;
    return this.#set({ status: 'failed', model, progress: null, result: null, fallback, message });
  }

  /** Shown while something before the setup runs (fetching Ollama). */
  preparing(model: string, message: string): LocalModelState {
    if (this.#busy) return this.#state;
    return this.#set({ status: 'checking', model, progress: null, result: null, fallback: null, message });
  }

  get busy(): boolean {
    return this.#busy !== null;
  }

  cancel(): LocalModelState {
    this.#abort?.abort();
    return this.#state;
  }

  async #request(path: string, body: unknown, signal: AbortSignal, method = 'POST'): Promise<Response> {
    try {
      return await this.#d.fetch(`${this.#d.baseUrl()}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal,
      });
    } catch (err) {
      if (signal.aborted) throw err;
      throw new SetupError("Ollama stopped answering. Check that it's still running, then try again.");
    }
  }

  async #json<T>(path: string, body: unknown, signal: AbortSignal, method = 'POST'): Promise<T> {
    const res = await this.#request(path, body, signal, method);
    const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!res.ok || !data || data.error) throw new SetupError(data?.error ?? `Ollama answered HTTP ${res.status}.`);
    return data;
  }

  /** The installed model with this name: its digest (first 12 characters), or null when it isn't there. */
  async #installed(model: string, signal: AbortSignal): Promise<string | null> {
    const tags = await this.#json<{ models?: { name?: string; model?: string; digest?: string }[] }>('/api/tags', undefined, signal, 'GET');
    const m = (tags.models ?? []).find((x) => sameModelName(x.name ?? x.model ?? '', model));
    return m ? (m.digest ?? '').slice(0, 12) : null;
  }

  /** `/api/pull` with streamed progress (one JSON object per line). Stops on cancel or when nothing moves for a while. */
  async #pull(model: string, signal: AbortSignal): Promise<void> {
    const stallMs = this.#d.pullStallMs ?? 120_000;
    const ac = new AbortController();
    const onAbort = (): void => ac.abort();
    signal.addEventListener('abort', onAbort);
    let stalled = false;
    let timer = setTimeout(() => {
      stalled = true;
      ac.abort();
    }, stallMs);
    const layers = new Map<string, { total: number; completed: number }>();
    let last = 0;
    try {
      const res = await this.#request('/api/pull', { model, stream: true }, ac.signal);
      if (!res.ok || !res.body) {
        const text = await res.text().catch(() => '');
        const err = (() => {
          try {
            return (JSON.parse(text) as { error?: string }).error;
          } catch {
            return null;
          }
        })();
        throw new SetupError(explainOllamaError(model, err ?? `HTTP ${res.status}`));
      }
      const decoder = new TextDecoder();
      let carry = '';
      let success = false;
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(timer);
        timer = setTimeout(() => {
          stalled = true;
          ac.abort();
        }, stallMs);
        carry += decoder.decode(chunk, { stream: true });
        const lines = carry.split('\n');
        carry = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          let ev: { status?: string; digest?: string; total?: number; completed?: number; error?: string };
          try {
            ev = JSON.parse(line) as typeof ev;
          } catch {
            continue;
          }
          if (ev.error) throw new SetupError(explainOllamaError(model, ev.error));
          if (ev.digest && typeof ev.total === 'number') layers.set(ev.digest, { total: ev.total, completed: ev.completed ?? 0 });
          if (ev.status === 'success') success = true;
          const t = this.#d.now();
          if (t - last >= 200 || success) {
            last = t;
            let completed = 0;
            let total = 0;
            for (const l of layers.values()) {
              completed += l.completed;
              total += l.total;
            }
            this.#set({ progress: total ? { completed, total } : null, message: total ? `Downloading ${model}: ${gb(completed)} of ${gb(total)}…` : `Downloading ${model}…` });
          }
        }
      }
      if (!success) throw new SetupError(`The download of ${model} ended before it finished. Try again: Ollama continues where it stopped.`);
    } catch (err) {
      if (signal.aborted) throw err;
      if (stalled) throw new SetupError(`The download of ${model} stopped making progress. Try again: Ollama continues where it stopped.`);
      throw err;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }

  async #chat(body: Record<string, unknown>, signal: AbortSignal): Promise<ChatReply> {
    const ac = new AbortController();
    const onAbort = (): void => ac.abort();
    signal.addEventListener('abort', onAbort);
    const limit = this.#d.chatTimeoutMs ?? 5 * 60_000;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, limit);
    try {
      const res = await this.#request('/api/chat', { ...body, stream: false }, ac.signal);
      const data = (await res.json().catch(() => null)) as ChatReply | null;
      if (!res.ok || !data || data.error) throw new SetupError(explainOllamaError(String(body['model']), data?.error ?? `HTTP ${res.status}`));
      return data;
    } catch (err) {
      if (signal.aborted) throw err;
      if (timedOut) throw new SetupError(`The model didn't answer within ${Math.round(limit / 60_000)} minutes, so it's too slow for this computer.`);
      throw err;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }

  async #delete(model: string): Promise<void> {
    try {
      await this.#d.fetch(`${this.#d.baseUrl()}/api/delete`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model }) });
      this.#d.log?.(`[local model] removed ${model}`);
    } catch {
      this.#d.log?.(`[local model] could not remove ${model}`);
    }
  }

  /**
   * Pulls (when it isn't there yet) and checks `entry`, after the user said yes to it. `fallback` is the next smaller
   * model that fits this computer, offered when this one is too slow or fails.
   */
  setup(entry: LocalModelEntry, fallback: LocalModelEntry | null): Promise<LocalModelState> {
    if (this.#busy) return this.#busy;
    const p = this.#run(entry, fallback).finally(() => {
      this.#busy = null;
      this.#abort = null;
    });
    this.#busy = p;
    return p;
  }

  async #run(entry: LocalModelEntry, fallbackEntry: LocalModelEntry | null): Promise<LocalModelState> {
    const model = entry.id;
    const copy = copyName(model);
    const fallback: LocalModelFallback | null = fallbackEntry
      ? { model: fallbackEntry.id, label: fallbackEntry.label, downloadBytes: Math.round(fallbackEntry.downloadBytes), licence: fallbackEntry.licence }
      : null;
    const ac = new AbortController();
    this.#abort = ac;
    const signal = ac.signal;
    /** This setup downloaded the model, all of it (so a failed check removes it again). */
    let pulledHere = false;
    let copyMade = false;
    this.#set({ status: 'checking', model, progress: null, result: null, fallback: null, message: 'Starting Ollama…' });
    try {
      const o = await this.#d.ensureRunning();
      if (o.status !== 'running') throw new SetupError(`Ollama isn't running, so ${model} can't be set up. ${o.message}`);

      let digest = await this.#installed(model, signal);
      if (!digest) {
        this.#set({ status: 'pulling', message: `Downloading ${model}…` });
        await this.#pull(model, signal);
        pulledHere = true;
        digest = await this.#installed(model, signal);
        if (!digest) throw new SetupError(`Ollama finished downloading ${model}, but doesn't list it. Try again.`);
      }
      this.#set({ status: 'checking', progress: null, message: `Checking ${model}…` });

      const show = await this.#json<{ capabilities?: string[] }>('/api/show', { model }, signal);
      const capabilities = show.capabilities ?? [];
      if (!capabilities.includes('tools')) throw new SetupError(`${model} can't call tools, which the hive's insects need, so it wasn't set up.`);

      // The app's own copy, with the context length set for this computer (OpenAI-style calls can't set it).
      await this.#json('/api/create', { model: copy, from: model, parameters: { num_ctx: entry.contextLength }, stream: false }, signal);
      copyMade = true;

      this.#set({ status: 'testing', message: `Testing ${model} on this computer (the first load can take a minute)…` });
      const thinks = capabilities.includes('thinking');
      // Load it first with a long warm-up (its load time is measured here), then time a real one. The first answers
      // right after a model loads can be several times slower than every later one (measured on the development PC:
      // Qwen3 8B wrote 10 words a second straight after the download and 50 later; Flint 40B read 70 a second on its
      // first long prompt and 415–468 later). The warm-up's prompt differs from the speed test's, so Ollama's prompt
      // cache can't make reading look faster than it is.
      const warmUp = await this.#chat({ model: copy, messages: [{ role: 'user', content: warmUpPrompt() }], options: { temperature: 0, num_predict: 4 }, ...(thinks ? { think: false } : {}) }, signal);
      const speedReply = await this.#chat(
        { model: copy, messages: [{ role: 'user', content: speedPrompt() }], options: { temperature: 0, num_predict: 160 }, ...(thinks ? { think: false } : {}) },
        signal,
      );
      const speed = speedOf({
        evalCount: speedReply.eval_count ?? 0,
        evalDurationNs: speedReply.eval_duration ?? 0,
        promptEvalCount: speedReply.prompt_eval_count ?? 0,
        promptEvalDurationNs: speedReply.prompt_eval_duration ?? 0,
        loadDurationNs: (warmUp.load_duration ?? 0) + (speedReply.load_duration ?? 0),
      });

      // How it sits in memory, while it is still loaded.
      const ps = await this.#json<{ models?: { name?: string; model?: string; size?: number; size_vram?: number }[] }>('/api/ps', undefined, signal, 'GET');
      const loaded = (ps.models ?? []).find((m) => sameModelName(m.name ?? m.model ?? '', copy));

      const toolReply = await this.#chat(
        { model: copy, messages: [{ role: 'user', content: CHECK_TOOL_PROMPT }], tools: [CHECK_TOOL], options: { temperature: 0 }, keep_alive: 0, ...(thinks ? { think: false } : {}) },
        signal,
      );
      const tool = judgeToolCall(toolReply.message ?? null);
      if (!tool.ok) throw new SetupError(`${model} didn't pass the tool check: ${tool.why}`);

      const check: LocalModelCheck = {
        ...speed,
        toolCall: true,
        memoryBytes: loaded?.size ?? null,
        gpuShare: loaded?.size ? gpuShareOf(loaded.size, loaded.size_vram ?? 0) : null,
      };
      const result: LocalModelResult = {
        model,
        copy,
        contextLength: entry.contextLength,
        digest,
        sameAsChecked: entry.digest ? entry.digest === digest : null,
        capabilities,
        check,
      };
      const where = check.gpuShare === null ? '' : `, ${Math.round(check.gpuShare * 100)}% on the graphics card`;
      const build = result.sameAsChecked === false ? ` Note: this isn't the exact build a person checked (${digest}, checked ${entry.digest}).` : '';
      const fast = judgeSpeed(speed);
      this.#d.log?.(`[local model] ${model}: ${speed.tokensPerSecond} tok/s, ${speed.promptTokensPerSecond} read/s, load ${speed.loadSeconds}s${where}`);
      if (!fast.ok) {
        return this.#set({
          status: 'too-slow',
          progress: null,
          result,
          fallback,
          message: `${model} works, but it's slow here. ${fast.why}${fallback ? ` ${fallback.label} is smaller and should be quicker.` : ''}${build}`,
        });
      }
      return this.#set({
        status: 'ready',
        progress: null,
        result,
        fallback: null,
        message: `${model} is ready: about ${speed.tokensPerSecond} words a second${where}, and its tool call worked.${build}`,
      });
    } catch (err) {
      const cancelled = signal.aborted;
      // Nothing half-done is kept: the app's copy goes; the model too if this setup pulled it and it failed.
      if (copyMade) await this.#delete(copy);
      if (pulledHere && !cancelled) await this.#delete(model);
      if (cancelled) {
        return this.#set({ status: 'cancelled', progress: null, result: null, fallback: null, message: `Setting up ${model} was cancelled. Nothing was kept but a finished download.` });
      }
      const message = err instanceof SetupError ? err.message : `Setting up ${model} failed (${err instanceof Error ? err.message : String(err)}).`;
      this.#d.log?.(`[local model] ${model} failed: ${message}`);
      return this.#set({
        status: 'failed',
        progress: null,
        result: null,
        fallback,
        message: `${message}${fallback ? ` ${fallback.label} (${gb(fallback.downloadBytes)}) can be tried instead.` : ''}`,
      });
    }
  }
}
