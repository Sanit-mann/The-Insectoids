/**
 * Choosing a project (Onboarding 08-D10): a new project in the Workplace by name, or an existing folder. A folder from
 * outside the Workplace is offered to be copied in; a folder without git is offered to become a repository. Every
 * offer says what it does first, and only the yes acts. Built from the app's own parts (Button from shadcn/ui,
 * InlineAlert from Kokonut UI). Used in setup's "First project" step and on the Queen screen.
 */
import type { WorkplaceView } from '@insectoids/shared';
import { Copy, FolderOpen, FolderPlus } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { InlineAlert } from '@/components/kokonutui/inline-alert';
import { Button } from '@/components/ui/button';
import { GitInitOffer } from './GitInitOffer';
import type { ProjectPicker } from './useProjectPicker';

const size = (bytes: number): string =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const files = (n: number): string => `${n.toLocaleString()} file${n === 1 ? '' : 's'}`;

/** The Workplace as main sees it (null while loading or when the call fails). */
export function useWorkplace(): WorkplaceView | null {
  const [w, setW] = useState<WorkplaceView | null>(null);
  useEffect(() => {
    let on = true;
    void window.insectoids.hive.workplace().then(
      (v) => on && setW(v),
      () => undefined,
    );
    return () => {
      on = false;
    };
  }, []);
  return w;
}

/** The offer to copy a folder from outside the Workplace in. */
export function CopyOffer({ picker }: { picker: ProjectPicker }) {
  const c = picker.copyOffer;
  if (!c) return null;
  if (c.refused) {
    return (
      <div data-refused="true" data-testid="copy-offer">
        <InlineAlert message={c.refused} onDismiss={picker.dismissOffer} title="That folder can't be copied in" tone="error" />
      </div>
    );
  }
  return (
    <section aria-labelledby="copy-offer-title" className="flex flex-col gap-3 rounded-2xl border border-st-waiting/40 bg-st-waiting/10 p-4" data-testid="copy-offer">
      <div className="flex flex-col gap-1">
        <h3 className="m-0 flex items-center gap-2 font-display text-base font-semibold text-text" id="copy-offer-title">
          <Copy aria-hidden="true" className="size-4 shrink-0 text-honey-text" />
          Copy this folder into your Workplace?
        </h3>
        <code className="break-all font-mono text-[13px] text-muted">{c.source}</code>
      </div>
      <p className="m-0 text-sm text-text">It's outside the Workplace. The hive works on a copy, so the original is never touched.</p>
      <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm text-text" data-testid="copy-offer-plan">
        <li data-testid="copy-offer-what">
          {c.git
            ? `Copies the git repository with its history (${files(c.files)}, ${size(c.bytes)}${c.git.branch ? `, branch ${c.git.branch}` : ''})`
            : `Copies ${files(c.files)} (${size(c.bytes)})`}{' '}
          to <code className="break-all font-mono">{c.target}</code>.
        </li>
        {c.git && c.git.uncommitted > 0 ? (
          <li data-testid="copy-offer-uncommitted">
            {c.git.uncommitted} uncommitted change{c.git.uncommitted === 1 ? '' : 's'} won&apos;t come along: commit them in the original first if you want them.
          </li>
        ) : null}
        {c.leftOut.length ? <li data-testid="copy-offer-left-out">Not copied (they can be rebuilt): {c.leftOut.join(', ')}.</li> : null}
        {!c.git ? <li>It isn&apos;t a git repository yet: after copying, the app offers to make it one.</li> : null}
      </ul>
      <div className="flex flex-wrap gap-2.5">
        <Button data-testid="copy-offer-confirm" disabled={picker.copying} onClick={() => void picker.copyIn()}>
          {picker.copying ? 'Copying…' : 'Copy it into the Workplace'}
        </Button>
        <Button disabled={picker.copying} onClick={picker.dismissOffer} variant="ghost">
          Not this folder
        </Button>
      </div>
    </section>
  );
}

/** New project by name (in the Workplace) and "Open a folder…", with the offers below. */
export function ProjectChooser({ picker, workplace }: { picker: ProjectPicker; workplace: WorkplaceView | null }) {
  const [name, setName] = useState('');
  const inputId = useId();
  const busy = picker.picking || picker.creating || picker.copying || picker.initializing;
  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (await picker.create(name)) setName('');
  };
  return (
    <div className="flex flex-col gap-3" data-testid="project-chooser">
      {workplace?.dir ? (
        <form className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-4" data-testid="new-project" onSubmit={(e) => void submit(e)}>
          <label className="text-sm font-semibold text-text" htmlFor={inputId}>
            New project
          </label>
          <p className="m-0 text-[13px] text-muted">
            Made as a folder in your Workplace: <code className="break-all font-mono">{workplace.dir}</code>
          </p>
          <div className="flex flex-wrap gap-2.5">
            <input
              className="min-h-10 min-w-[220px] flex-1 rounded-[10px] border border-line bg-ground px-3 text-sm text-text outline-none focus-visible:ring-2 focus-visible:ring-honey"
              id={inputId}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Recipe site"
              value={name}
            />
            <Button data-testid="new-project-create" disabled={busy || !name.trim()} type="submit">
              <FolderPlus aria-hidden="true" />
              {picker.creating ? 'Making it…' : 'Make the project'}
            </Button>
          </div>
        </form>
      ) : null}
      <div className="flex flex-wrap items-center gap-2.5">
        <Button disabled={busy} onClick={() => void picker.pick()} variant="outline">
          <FolderOpen aria-hidden="true" />
          {picker.picking ? 'Choosing…' : 'Open a folder…'}
        </Button>
        {workplace?.dir ? <span className="text-[13px] text-muted">A folder from outside the Workplace is copied in first.</span> : null}
      </div>
      <CopyOffer picker={picker} />
      <GitInitOffer picker={picker} />
      {picker.error ? <InlineAlert message={picker.error} onDismiss={picker.clearError} title="That didn't work" tone="error" /> : null}
    </div>
  );
}
