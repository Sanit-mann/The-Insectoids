import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type LocalModelEntry, type ModelPick, gpuShareOf, nextSmaller, pickLocalModel, sameModelName } from '@insectoids/harness';
import {
  type HardwareInfo,
  type InstalledModel,
  LOCAL_MODEL_PROVIDER_ID,
  type LocalModelOverview,
  type LocalModelResult,
  LocalModelResultSchema,
  type LocalModelResultMessage,
  OllamaModelNameSchema,
  type OllamaState,
  type Provider,
} from '@insectoids/shared';
import { hardwareSummary } from './hardware';
import type { LocalModelSetup } from './ollama/local-model';
import type { ProvidersStore } from './providers';

/**
 * Settings → Local model and the setup offer (Phase 5 A5): one place that puts the pieces together.
 * - The hardware check (A1) and the model table (A2) make the offer: the pick for this computer, a smaller
 *   fallback, every option with its size, licence and reason.
 * - Ollama (A3) is fetched first when it's missing and the user said yes to the offer that named it.
 * - The model is pulled and checked (A4); when it works, it becomes the provider `local-model`, with its context
 *   length and tool support, so OpenCode can run the hive's work on it. Its check is kept in `local-model.json`.
 * - Removing a model shows its size first (in the UI); removing the one in use removes its provider too.
 */

export interface LocalModelServiceDeps {
  ollama: {
    readonly state: OllamaState;
    readonly url: string;
    recheck(): Promise<OllamaState>;
    fetch(): Promise<OllamaState>;
    cancel(): OllamaState;
  };
  setup: LocalModelSetup;
  providers: ProvidersStore;
  /** The hardware check (A1); under e2e a fixed computer. */
  hardware: () => Promise<HardwareInfo>;
  /** Today (YYYY-MM-DD) for the 14-day rule. */
  today: () => string;
  /** Where `local-model.json` is kept (userData). */
  dir: string;
  fetch: typeof fetch;
  /** OpenCode's card in the hive: its state and words; null while the hive isn't up. */
  opencode: () => Promise<{ state: string; message: string } | null>;
  /** Asks the hive to look at its engines again (OpenCode becomes ready with the new provider). */
  recheckEngines: () => Promise<void>;
  onChange: (o: LocalModelOverview) => void;
  now: () => number;
  table?: readonly LocalModelEntry[];
  log?: (line: string) => void;
}

interface Saved {
  result: LocalModelResult;
  checkedAt: number;
}

const gb = (n: number): string => `${(n / 1024 ** 3).toFixed(1)} GB`;

export class LocalModelService {
  readonly #d: LocalModelServiceDeps;
  #hw: HardwareInfo | null = null;
  #hwRead: Promise<HardwareInfo | null> | null = null;
  #installed: InstalledModel[] = [];
  #loaded: LocalModelOverview['loaded'] = [];
  #opencode: LocalModelOverview['opencode'] = null;
  #pushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(d: LocalModelServiceDeps) {
    this.#d = d;
  }

  get #file(): string {
    return join(this.#d.dir, 'local-model.json');
  }

  #saved(): Saved | null {
    if (!existsSync(this.#file)) return null;
    try {
      const raw = JSON.parse(readFileSync(this.#file, 'utf8')) as { result?: unknown; checkedAt?: unknown };
      const result = LocalModelResultSchema.safeParse(raw.result);
      return result.success && typeof raw.checkedAt === 'number' ? { result: result.data, checkedAt: raw.checkedAt } : null;
    } catch {
      return null;
    }
  }

  async #hardware(fresh = false): Promise<HardwareInfo | null> {
    if (fresh || (!this.#hw && !this.#hwRead)) {
      this.#hwRead = this.#d.hardware().then(
        (hw) => {
          this.#hw = hw;
          return hw;
        },
        () => null,
      );
    }
    return this.#hw ?? (await this.#hwRead);
  }

  #pick(hw: HardwareInfo | null): ModelPick | null {
    if (!hw) return null;
    const o = this.#d.ollama.state.status;
    return pickLocalModel(hw, { today: this.#d.today(), ollamaMissing: o === 'missing' || o === 'unsupported', ...(this.#d.table ? { table: this.#d.table } : {}) });
  }

  /** The models in Ollama and what's loaded (only when it runs). */
  async #readOllama(): Promise<void> {
    if (this.#d.ollama.state.status !== 'running') {
      this.#installed = [];
      this.#loaded = [];
      return;
    }
    const saved = this.#saved();
    const inUse = (name: string): boolean => Boolean(saved && (sameModelName(name, saved.result.model) || sameModelName(name, saved.result.copy)));
    try {
      const tags = (await (await this.#d.fetch(`${this.#d.ollama.url}/api/tags`, { signal: AbortSignal.timeout(5_000) })).json()) as { models?: { name?: string; size?: number }[] };
      this.#installed = (tags.models ?? [])
        .filter((m) => typeof m.name === 'string')
        .map((m) => ({ name: m.name!, sizeBytes: Math.max(0, Math.round(m.size ?? 0)), appCopy: m.name!.startsWith('insectoids-'), inUse: inUse(m.name!) }));
      const ps = (await (await this.#d.fetch(`${this.#d.ollama.url}/api/ps`, { signal: AbortSignal.timeout(5_000) })).json()) as { models?: { name?: string; size?: number; size_vram?: number }[] };
      this.#loaded = (ps.models ?? [])
        .filter((m) => typeof m.name === 'string')
        .map((m) => ({ name: m.name!, memoryBytes: Math.max(0, Math.round(m.size ?? 0)), gpuShare: gpuShareOf(m.size ?? 0, m.size_vram ?? 0) }));
    } catch {
      this.#d.log?.('[local model] could not read the models in Ollama');
    }
  }

  async #readOpenCode(): Promise<void> {
    this.#opencode = await this.#d.opencode().catch(() => null);
  }

  #hiveTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * The hive changed (its engines were checked, or the Brain restarted): OpenCode's state is read again, and the window
   * hears of it if it moved. The first overview can come before the hive has looked at its engines (seen on a slow CI
   * runner), and the OpenCode note must not stay stuck on what it was then.
   */
  hiveChanged(): void {
    if (this.#hiveTimer) return;
    this.#hiveTimer = setTimeout(() => {
      this.#hiveTimer = null;
      const before = JSON.stringify(this.#opencode);
      void this.#readOpenCode().then(() => {
        if (JSON.stringify(this.#opencode) !== before) this.push();
      });
    }, 300);
  }

  /** Builds the overview from what is known now (no slow calls). */
  #build(): LocalModelOverview {
    const hw = this.#hw;
    const pick = this.#pick(hw);
    const installed = (id: string): boolean => this.#installed.some((m) => sameModelName(m.name, id));
    const saved = this.#saved();
    const provider = this.#d.providers.get(LOCAL_MODEL_PROVIDER_ID);
    return {
      ollama: this.#d.ollama.state,
      hardware: hw ? { summary: hardwareSummary(hw), notes: hw.notes } : null,
      pick: pick?.pick?.entry.id ?? null,
      fallback: pick?.fallback?.entry.id ?? null,
      options: (pick?.options ?? []).map((o) => ({
        model: o.entry.id,
        label: o.entry.label,
        maker: o.entry.maker,
        licence: o.entry.licence,
        downloadBytes: Math.round(o.entry.downloadBytes),
        memoryBytes: Math.round(o.entry.memoryBytes),
        contextLength: o.entry.contextLength,
        placement: o.placement,
        gpuShare: Math.round(o.gpuShare * 100) / 100,
        reason: o.reason,
        checked: o.entry.checked,
        installed: installed(o.entry.id),
      })),
      waiting: (pick?.waiting ?? []).map((w) => ({ model: w.entry.id, label: w.entry.label, availableOn: w.availableOn })),
      why: hw ? (pick?.why ?? null) : "This computer's hardware couldn't be read.",
      current: saved && provider?.managed === 'local-model' ? { result: saved.result, checkedAt: saved.checkedAt, enabled: provider.enabled } : null,
      installed: this.#installed,
      loaded: this.#loaded,
      setup: this.#d.setup.state,
      opencode: this.#opencode,
    };
  }

  /** Sends the overview to the window, at most a few times a second (downloads report often). */
  push(): void {
    if (this.#pushTimer) return;
    this.#pushTimer = setTimeout(() => {
      this.#pushTimer = null;
      this.#d.onChange(this.#build());
    }, 150);
  }

  async overview(): Promise<LocalModelOverview> {
    await this.#hardware();
    if (this.#d.ollama.state.checkedAt === null) await this.#d.ollama.recheck();
    await Promise.all([this.#readOllama(), this.#readOpenCode()]);
    return this.#build();
  }

  async recheck(): Promise<LocalModelOverview> {
    await this.#hardware(true);
    await this.#d.ollama.recheck();
    await Promise.all([this.#readOllama(), this.#readOpenCode()]);
    const o = this.#build();
    this.#d.onChange(o);
    return o;
  }

  cancel(): Promise<LocalModelOverview> {
    if (this.#d.ollama.state.status === 'downloading') this.#d.ollama.cancel();
    this.#d.setup.cancel();
    return this.overview();
  }

  /**
   * Sets up `model` from the offer: only a model the table offers for this computer. Fetches Ollama first when it is
   * missing (the offer named it), then pulls and checks the model; when it works, it becomes the `local-model` provider.
   */
  async setup(model: string): Promise<LocalModelOverview> {
    if (this.#d.setup.busy || this.#d.ollama.state.status === 'downloading') return this.overview();
    const hw = await this.#hardware();
    const pick = this.#pick(hw);
    const option = pick?.options.find((o) => o.entry.id === model);
    if (!pick || !option) {
      this.#d.setup.refuse(model, `${model} isn't one of the models the app offers for this computer, so nothing was downloaded.`);
      return this.overview();
    }
    const entry = option.entry;
    const smaller = nextSmaller(pick, entry.id);

    let o = await this.#d.ollama.recheck();
    if (o.status === 'missing' || (o.status === 'too-old' && o.offer)) {
      if (o.offer && !o.offer.enoughSpace) {
        this.#d.setup.refuse(model, o.message);
        return this.overview();
      }
      this.#d.setup.preparing(model, `Fetching Ollama ${o.offer?.version ?? ''} first…`.replace('  ', ' '));
      o = await this.#d.ollama.fetch();
      if (o.status !== 'running') {
        this.#d.setup.refuse(model, `Ollama couldn't be set up, so ${entry.label} wasn't downloaded. ${o.message}`);
        return this.overview();
      }
    }
    if (o.status === 'too-old' || o.status === 'unsupported' || o.status === 'error') {
      this.#d.setup.refuse(model, o.message);
      return this.overview();
    }

    const s = await this.#d.setup.setup(entry, smaller);
    if ((s.status === 'ready' || s.status === 'too-slow') && s.result) {
      this.#useModel(entry, s.result, s.message);
      await this.#d.recheckEngines().catch(() => undefined);
    }
    await Promise.all([this.#readOllama(), this.#readOpenCode()]);
    const out = this.#build();
    this.#d.onChange(out);
    return out;
  }

  /** The checked model becomes the provider the hive uses for local work. */
  #useModel(entry: LocalModelEntry, result: LocalModelResult, message: string): void {
    const provider: Provider = {
      id: LOCAL_MODEL_PROVIDER_ID,
      label: `Local model (${entry.label})`,
      preset: 'ollama',
      baseUrl: `${this.#d.ollama.url}/v1`,
      secretRef: null,
      models: { strongest: result.copy, standard: result.copy, light: result.copy },
      enabled: this.#d.providers.get(LOCAL_MODEL_PROVIDER_ID)?.enabled ?? true,
      limits: { contextLength: result.contextLength, tools: result.capabilities.includes('tools'), tier: entry.tier },
      managed: 'local-model',
    };
    this.#d.providers.save(provider);
    // The check is the provider's test: it listed the model and called it.
    this.#d.providers.recordTest(LOCAL_MODEL_PROVIDER_ID, true, message, [result.copy], this.#d.now());
    writeFileSync(this.#file, `${JSON.stringify({ result, checkedAt: this.#d.now() }, null, 2)}\n`);
    this.#d.log?.(`[local model] ${result.copy} is the local model (${result.contextLength} context)`);
  }

  /** Removes a model from Ollama. The current model (or its copy) takes its copy and the provider with it. */
  async remove(name: string): Promise<LocalModelResultMessage> {
    const parsed = OllamaModelNameSchema.safeParse(name);
    if (!parsed.success) return { ok: false, error: "That isn't a model name." };
    if (this.#d.setup.busy) return { ok: false, error: 'Wait for the model setup to finish first.' };
    await this.#readOllama();
    const found = this.#installed.find((m) => sameModelName(m.name, name));
    if (!found) return { ok: false, error: `${name} isn't in Ollama.` };
    const saved = this.#saved();
    const current = saved && (sameModelName(name, saved.result.model) || sameModelName(name, saved.result.copy));
    const names = current && saved ? [saved.result.copy, saved.result.model] : [found.name];
    for (const n of names) {
      if (!this.#installed.some((m) => sameModelName(m.name, n))) continue;
      try {
        const res = await this.#d.fetch(`${this.#d.ollama.url}/api/delete`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: n }) });
        if (!res.ok) return { ok: false, error: `Ollama couldn't remove ${n} (HTTP ${res.status}).` };
      } catch {
        return { ok: false, error: "Ollama stopped answering, so nothing was removed. Check that it's running." };
      }
    }
    if (current) {
      if (this.#d.providers.get(LOCAL_MODEL_PROVIDER_ID)) this.#d.providers.remove(LOCAL_MODEL_PROVIDER_ID);
      rmSync(this.#file, { force: true });
      await this.#d.recheckEngines().catch(() => undefined);
    }
    this.#d.log?.(`[local model] removed ${names.join(' and ')} (${gb(found.sizeBytes)})`);
    await Promise.all([this.#readOllama(), this.#readOpenCode()]);
    this.#d.onChange(this.#build());
    return { ok: true };
  }

  /** The local model is set up and switched on (the setup checklist's item). */
  get ready(): boolean {
    const p = this.#d.providers.get(LOCAL_MODEL_PROVIDER_ID);
    return Boolean(p?.managed === 'local-model' && p.enabled && this.#saved());
  }
}
