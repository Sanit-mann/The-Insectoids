/**
 * Any folder as a project: the offer to make the picked folder a git repository, shown before anything happens
 * (setup's "First project" step and the Queen screen). Built from the app's own parts (Button from shadcn/ui,
 * InlineAlert from Kokonut UI), in the style of Settings' sections. Status is always in words.
 */
import { FolderGit2, ShieldCheck } from 'lucide-react';
import { InlineAlert } from '@/components/kokonutui/inline-alert';
import { Button } from '@/components/ui/button';
import type { ProjectPicker } from './useProjectPicker';

const size = (bytes: number): string =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const files = (n: number): string => `${n.toLocaleString()} file${n === 1 ? '' : 's'}`;

export function GitInitOffer({ picker }: { picker: ProjectPicker }) {
  const o = picker.offer;
  if (!o) return null;
  const p = o.preview;
  if (p.refused) {
    return (
      <div data-testid="git-init-offer" data-refused="true">
        <InlineAlert message={p.refused} onDismiss={picker.dismissOffer} title="That folder can't be a project" tone="error" />
      </div>
    );
  }
  const notGit = p.state === 'not-git';
  const leftOut = [
    ...p.leftOut.folders.map((f) => `${f.name} (${files(f.files)})`),
    ...(p.leftOut.secretCount ? [`${p.leftOut.secretCount} secret-looking file${p.leftOut.secretCount === 1 ? '' : 's'} (${p.leftOut.secrets.join(', ')}${p.leftOut.secretCount > p.leftOut.secrets.length ? ', …' : ''})`] : []),
  ];
  return (
    <section aria-labelledby="git-init-title" className="flex flex-col gap-3 rounded-2xl border border-st-waiting/40 bg-st-waiting/10 p-4" data-testid="git-init-offer">
      <div className="flex flex-col gap-1">
        <h3 className="m-0 flex items-center gap-2 font-display text-base font-semibold text-text" id="git-init-title">
          <FolderGit2 aria-hidden="true" className="size-4 shrink-0 text-honey-text" />
          {notGit ? 'Make this folder a git repository?' : 'Give this repository its first commit?'}
        </h3>
        <code className="break-all font-mono text-[13px] text-muted">{p.path}</code>
      </div>
      <p className="m-0 text-sm text-text">
        {notGit ? "It isn't a git repository yet. " : 'It is a git repository without a first commit yet. '}
        The hive works on git projects, so every change can be reviewed and undone.
      </p>
      <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm text-text" data-testid="git-init-plan">
        {notGit ? (
          <li>
            Runs <code className="font-mono">git init</code> here (branch <code className="font-mono">main</code>).
          </li>
        ) : null}
        <li data-testid="git-init-commit">
          {p.files === 0 ? 'Makes an empty first commit (the folder has no files yet)' : `Makes a first commit of ${files(p.files)} (${size(p.bytes)})`}, by{' '}
          {o.commitAs ?? 'The Insectoids (git has no name set on this computer)'}.
        </li>
        {leftOut.length ? (
          <li data-testid="git-init-left-out">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck aria-hidden="true" className="size-4 shrink-0 text-st-done" />
              Left out, kept on disk:
            </span>{' '}
            {leftOut.join('; ')}.
          </li>
        ) : null}
        <li>No file of yours changes. What's left out goes in git's own list inside the new .git folder.</li>
      </ul>
      <div className="flex flex-wrap gap-2.5">
        <Button data-testid="git-init-confirm" disabled={picker.initializing} onClick={() => void picker.initialize()}>
          {picker.initializing ? 'Making it a repository…' : notGit ? 'Make it a git repository' : 'Make the first commit'}
        </Button>
        <Button disabled={picker.initializing} onClick={picker.dismissOffer} variant="ghost">
          Not this folder
        </Button>
      </div>
    </section>
  );
}
