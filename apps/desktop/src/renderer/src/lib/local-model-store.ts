import { useEffect, useSyncExternalStore } from 'react';
import type { LocalModelOverview } from '@insectoids/shared';

/**
 * The renderer's one copy of the local model overview (Phase 5 A5), shared by the setup offer and Settings → Local
 * model. Reads `localModel.overview()` when first used and follows the `onChanged` pushes (downloads and checks
 * report while they run). Every action resolves to the fresh overview, which replaces ours.
 */
export interface LocalModelView {
  overview: LocalModelOverview | null;
  /** Set when reading it failed (shown with "Try again"). */
  error: string | null;
}

let view: LocalModelView = { overview: null, error: null };
const listeners = new Set<() => void>();
let started = false;

function set(next: Partial<LocalModelView>): void {
  view = { ...view, ...next };
  for (const l of listeners) l();
}

const message = (err: unknown): string => {
  const text = err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err);
  // A reply that didn't match the contract (a schema dump) is never shown as it is.
  return /^\s*\[\s*\{[\s\S]*"code"/.test(text) ? `The app got an answer it didn't expect. Press "Check again"; if it keeps happening, restart the app.` : text;
};

export async function refreshLocalModel(): Promise<void> {
  try {
    set({ overview: await window.insectoids.localModel.overview(), error: null });
  } catch (err) {
    set({ error: message(err) });
  }
}

function start(): void {
  if (started) return;
  started = true;
  window.insectoids.localModel.onChanged((o) => set({ overview: o, error: null }));
  window.insectoids.ollama.onChanged(() => void refreshLocalModel());
  void refreshLocalModel();
}

/** Runs an action that returns the fresh overview; a failure becomes `error`. */
async function act(fn: () => Promise<LocalModelOverview>): Promise<void> {
  try {
    set({ overview: await fn(), error: null });
  } catch (err) {
    set({ error: message(err) });
  }
}

export const localModelActions = {
  recheck: () => act(() => window.insectoids.localModel.recheck()),
  setup: (model: string) => act(() => window.insectoids.localModel.setup(model)),
  cancel: () => act(() => window.insectoids.localModel.cancel()),
  /** Resolves to null when removed, else the reason in words. */
  remove: async (name: string): Promise<string | null> => {
    try {
      const r = await window.insectoids.localModel.remove(name);
      await refreshLocalModel();
      return r.ok ? null : r.error;
    } catch (err) {
      return message(err);
    }
  },
  startOllama: () => act(async () => (await window.insectoids.ollama.start(), window.insectoids.localModel.overview())),
  stopOllama: () => act(async () => (await window.insectoids.ollama.stop(), window.insectoids.localModel.overview())),
};

export function useLocalModel(): LocalModelView {
  useEffect(start, []);
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => view,
  );
}
