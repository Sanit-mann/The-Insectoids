import type { ProjectInitPreview } from '@insectoids/shared';
import { useState } from 'react';
import { refresh } from '@/lib/hive-store';

/** The offer to make the picked folder a git repository (the folder isn't one, or has no first commit yet). */
export interface GitInitOffer {
  preview: ProjectInitPreview;
  /** Who the first commit is by: the user's git name and email, or null for "The Insectoids". */
  commitAs: string | null;
}

export interface ProjectPicker {
  pick: () => Promise<void>;
  picking: boolean;
  error: string | null;
  clearError: () => void;
  /** Set when the picked folder isn't a git repository yet: shown before anything happens. */
  offer: GitInitOffer | null;
  /** The user said yes: main makes that folder a repository with a first commit and opens it. */
  initialize: () => Promise<void>;
  initializing: boolean;
  dismissOffer: () => void;
}

/**
 * Opens the folder picker in main, which opens a git repository as the project. Any other folder comes back as an
 * offer to make it one (with what that commits and leaves out); only `initialize` acts on it, and main initializes
 * only the folder it offered.
 */
export function useProjectPicker(): ProjectPicker {
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offer, setOffer] = useState<GitInitOffer | null>(null);
  const [initializing, setInitializing] = useState(false);
  const message = (e: unknown): string => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

  const pick = async (): Promise<void> => {
    setPicking(true);
    setError(null);
    setOffer(null);
    try {
      const result = await window.insectoids.hive.pickProject();
      if (!result) return; // cancelled
      if ('needsGitInit' in result) {
        setOffer({ preview: result.preview, commitAs: result.commitAs });
        return;
      }
      await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setPicking(false);
    }
  };

  const initialize = async (): Promise<void> => {
    setInitializing(true);
    setError(null);
    try {
      const r = await window.insectoids.hive.initProject();
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setOffer(null);
      await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setInitializing(false);
    }
  };

  // Withdrawn in main too, so the folder can't be made a repository after the user said no.
  const dismissOffer = (): void => {
    setOffer(null);
    void window.insectoids.hive.dismissProjectOffer().catch(() => undefined);
  };

  return { pick, picking, error, clearError: () => setError(null), offer, initialize, initializing, dismissOffer };
}
