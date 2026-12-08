import type { ProjectCopyPreview, ProjectInitPreview } from '@insectoids/shared';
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
  /** 08-D10: set when the picked folder is outside the Workplace: the offer to copy it in. */
  copyOffer: ProjectCopyPreview | null;
  /** The user said yes: main copies that folder into the Workplace and opens the copy (or offers git for it). */
  copyIn: () => Promise<void>;
  copying: boolean;
  /** 08-D10: a new project in the Workplace by name. Resolves to true when it was made and opened. */
  create: (name: string) => Promise<boolean>;
  creating: boolean;
  dismissOffer: () => void;
}

/**
 * Opens the folder picker in main, which opens a git repository as the project. Any other folder comes back as an
 * offer: to make it a git repository, or (from outside the Workplace) to copy it in. Only the yes acts on it, and
 * main acts only on the folder it offered. New projects are made in the Workplace by name.
 */
export function useProjectPicker(): ProjectPicker {
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offer, setOffer] = useState<GitInitOffer | null>(null);
  const [copyOffer, setCopyOffer] = useState<ProjectCopyPreview | null>(null);
  const [initializing, setInitializing] = useState(false);
  const [copying, setCopying] = useState(false);
  const [creating, setCreating] = useState(false);
  const message = (e: unknown): string => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

  const pick = async (): Promise<void> => {
    setPicking(true);
    setError(null);
    setOffer(null);
    setCopyOffer(null);
    try {
      const result = await window.insectoids.hive.pickProject();
      if (!result) return; // cancelled
      if ('needsGitInit' in result) {
        setOffer({ preview: result.preview, commitAs: result.commitAs });
        return;
      }
      if ('needsCopy' in result) {
        setCopyOffer(result.preview);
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

  const copyIn = async (): Promise<void> => {
    setCopying(true);
    setError(null);
    try {
      const r = await window.insectoids.hive.copyProject();
      setCopyOffer(null);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      // A plain folder's copy comes back with the offer to make it a git repository.
      if ('needsGitInit' in r) setOffer({ preview: r.preview, commitAs: r.commitAs });
      else await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setCopying(false);
    }
  };

  const create = async (name: string): Promise<boolean> => {
    setCreating(true);
    setError(null);
    try {
      const r = await window.insectoids.hive.newProject(name);
      if (!r.ok) {
        setError(r.error);
        return false;
      }
      setOffer(null);
      setCopyOffer(null);
      await refresh();
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setCreating(false);
    }
  };

  // Withdrawn in main too, so the folder can't be changed after the user said no.
  const dismissOffer = (): void => {
    setOffer(null);
    setCopyOffer(null);
    void window.insectoids.hive.dismissProjectOffer().catch(() => undefined);
  };

  return {
    pick,
    picking,
    error,
    clearError: () => setError(null),
    offer,
    initialize,
    initializing,
    copyOffer,
    copyIn,
    copying,
    create,
    creating,
    dismissOffer,
  };
}
