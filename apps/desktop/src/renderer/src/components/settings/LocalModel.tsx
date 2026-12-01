/**
 * The free local model (Phase 5 A5; Onboarding 08-D9): the offer in setup and Settings → Local model.
 * Built from the app's own parts (Button, Dialog from shadcn/ui; InlineAlert from Kokonut UI), like Settings → Containers.
 *
 * Nothing downloads before the user presses the set-up button, and the offer names first what, how big and its licence
 * (Ollama's too, when it has to be fetched). Status is always in words next to any icon.
 */
import type { EngineCard, InstalledModel, LocalModelOption, LocalModelOverview } from '@insectoids/shared';
import { CircleCheck, Cpu, Download, LoaderCircle, Play, RefreshCw, Square, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { EngineInstall } from '@/components/connections/EngineInstall';
import { InlineAlert } from '@/components/kokonutui/inline-alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useHive } from '@/lib/hive-store';
import { localModelActions, refreshLocalModel, useLocalModel } from '@/lib/local-model-store';
import { cn } from '@/lib/utils';

const gb = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
const pct = (share: number): string => `${Math.round(share * 100)}%`;

/** Something is downloading or being checked right now (Ollama or the model). */
function working(o: LocalModelOverview): boolean {
  return ['downloading', 'verifying', 'unpacking', 'starting'].includes(o.ollama.status) || ['pulling', 'checking', 'testing'].includes(o.setup.status);
}

function Progress({ o }: { o: LocalModelOverview }) {
  const p = o.ollama.status === 'downloading' ? o.ollama.progress : o.setup.status === 'pulling' ? (o.setup.progress ? { received: o.setup.progress.completed, total: o.setup.progress.total } : null) : null;
  const words = o.ollama.status === 'downloading' || o.ollama.status === 'verifying' || o.ollama.status === 'unpacking' || o.ollama.status === 'starting' ? o.ollama.message : o.setup.message;
  const share = p && p.total > 0 ? Math.min(100, Math.round((p.received / p.total) * 100)) : null;
  return (
    <div className="flex flex-col gap-2.5 rounded-2xl border border-line bg-surface p-4" data-testid="local-model-progress">
      <p aria-live="polite" className="m-0 flex items-center gap-2 text-sm text-text">
        <LoaderCircle aria-hidden="true" className="size-4 shrink-0 motion-safe:animate-spin" />
        {words}
      </p>
      {p ? (
        <div
          aria-label="Download progress"
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={share ?? 0}
          aria-valuetext={`${gb(p.received)} of ${gb(p.total)}`}
          className="h-2 overflow-hidden rounded-full bg-surface-2"
          role="progressbar"
        >
          <div className="h-full rounded-full bg-honey motion-safe:transition-[width]" style={{ width: `${share ?? 0}%` }} />
        </div>
      ) : null}
      <div>
        <Button data-testid="local-model-cancel" onClick={() => void localModelActions.cancel()} size="sm" variant="outline">
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** What happened last time, with the smaller model offered when there is one. */
function Outcome({ o }: { o: LocalModelOverview }) {
  const s = o.setup;
  if (s.status === 'idle' || working(o)) return null;
  if (s.status === 'ready') return <InlineAlert className="w-full" message={s.message} title="The local model is ready" tone="ok" />;
  const fallback = s.fallback;
  const actions = fallback ? [{ label: `Try ${fallback.label} (${gb(fallback.downloadBytes)}, ${fallback.licence})`, onClick: () => void localModelActions.setup(fallback.model), primary: true }] : [];
  if (s.status === 'too-slow') return <InlineAlert actions={actions} message={s.message} title="It works, but it's slow here" tone="waiting" />;
  if (s.status === 'cancelled') return <InlineAlert message={s.message} title="Setup was cancelled" tone="waiting" />;
  return <InlineAlert actions={actions} message={s.message} title="The local model couldn't be set up" tone="error" />;
}

function OptionRow({ option, selected, onSelect, name }: { option: LocalModelOption; selected: boolean; onSelect: () => void; name: string }) {
  const id = useId();
  return (
    <label
      className={cn(
        'flex cursor-pointer gap-3 rounded-2xl border bg-surface p-3.5 focus-within:ring-2 focus-within:ring-honey',
        selected ? 'border-honey' : 'border-line hover:bg-surface-2',
      )}
      data-testid={`local-model-option-${option.model}`}
      htmlFor={id}
    >
      <input checked={selected} className="mt-1 size-4 accent-honey" id={id} name={name} onChange={onSelect} type="radio" value={option.model} />
      <span className="flex min-w-0 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-text">
          {option.label}
          <span className="font-normal text-muted">
            {option.maker} · {option.installed ? 'already downloaded' : `${gb(option.downloadBytes)} download`} · {option.licence} licence
          </span>
          {option.checked ? null : <span className="rounded-full border border-line px-2 text-xs font-normal text-muted">untested</span>}
        </span>
        <span className="text-[13px] text-muted">{option.reason}</span>
      </span>
    </label>
  );
}

/** OpenCode runs local models: say so when it's missing, with the usual install dialog (it asks first). */
function OpenCodeNeeded({ o }: { o: LocalModelOverview }) {
  const { snapshot } = useHive();
  const state = o.opencode?.state;
  if (state !== 'missing' && state !== 'outdated') return null;
  const card: EngineCard | undefined = snapshot?.engines.find((e) => e.id === 'opencode');
  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-4" data-testid="local-model-opencode">
      <p className="m-0 text-sm text-text">
        The hive runs local models through OpenCode, which {state === 'outdated' ? 'needs an update' : "isn't installed yet"}. The model can be set up now; the hive uses it once OpenCode is there.
      </p>
      {card ? <EngineInstall engine={card} offer /> : <p className="m-0 text-sm text-muted">{o.opencode?.message}</p>}
    </div>
  );
}

/**
 * The offer: which model fits this computer, what setting it up downloads (with sizes and licences), and the button.
 * `onNotNow` adds "Not now" (setup); the checklist keeps the item open either way.
 */
export function LocalModelOffer({ onNotNow, switching = false }: { onNotNow?: () => void; switching?: boolean }) {
  const { overview: o, error } = useLocalModel();
  const [chosen, setChosen] = useState<string | null>(null);
  const name = useId();
  if (!o) {
    return error ? (
      <InlineAlert actions={[{ label: 'Try again', onClick: () => void refreshLocalModel(), primary: true }]} message={error} title="Couldn't look for a local model" tone="error" />
    ) : (
      <div aria-busy="true" aria-label="Looking at this computer" className="h-24 rounded-2xl bg-surface-2 motion-safe:animate-pulse" role="status" />
    );
  }
  // Switching never offers the model already in use.
  const inUse = o.current?.result.model ?? null;
  const options = switching ? o.options.filter((x) => x.model !== inUse) : o.options;
  const choice = options.find((x) => x.model === (chosen ?? (switching ? null : o.pick))) ?? (switching ? null : options[0]) ?? null;
  const ollamaOffer = o.ollama.offer && (o.ollama.status === 'missing' || o.ollama.status === 'too-old') ? o.ollama.offer : null;
  const blocked = !ollamaOffer && (o.ollama.status === 'too-old' || o.ollama.status === 'unsupported' || o.ollama.status === 'error');
  return (
    <div className="flex flex-col gap-4" data-testid="local-model-offer">
      {o.hardware ? (
        <p className="m-0 flex items-center gap-2 text-sm text-muted" data-testid="local-model-hardware">
          <Cpu aria-hidden="true" className="size-4 shrink-0" />
          This computer: {o.hardware.summary}.
        </p>
      ) : null}
      {working(o) ? (
        <Progress o={o} />
      ) : switching && options.length === 0 ? (
        <p className="m-0 text-sm text-muted">No other model from the app's list fits this computer.</p>
      ) : o.options.length === 0 ? (
        <InlineAlert
          message={`${o.why ?? "None of the app's models fits this computer."}${o.waiting.length ? ` ${o.waiting.map((w) => `${w.label} can be set up from ${w.availableOn}.`).join(' ')}` : ''}`}
          title="No local model fits this computer yet"
          tone="waiting"
        />
      ) : (
        <>
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
            <legend className="mb-2 p-0 text-sm text-text">{switching ? 'Switch to another model:' : 'The model that fits this computer best is chosen; you can pick another.'}</legend>
            {options.map((opt) => (
              <OptionRow key={opt.model} name={name} onSelect={() => setChosen(opt.model)} option={opt} selected={choice?.model === opt.model} />
            ))}
          </fieldset>
          {blocked ? <InlineAlert message={o.ollama.message} title="Ollama needs your attention first" tone="waiting" /> : null}
          {choice ? (
            <p className="m-0 text-sm text-text" data-testid="local-model-offer-summary">
              {ollamaOffer
                ? `First Ollama ${ollamaOffer.version} is downloaded (${gb(ollamaOffer.downloadBytes)}, ${ollamaOffer.licence} licence, from Ollama's GitHub releases) into ${ollamaOffer.folder}. Then `
                : ''}
              {choice.installed
                ? `${choice.label} is already downloaded, so it is only checked: a short speed test and one tool call.`
                : `${ollamaOffer ? '' : 'Setting it up downloads '}${choice.label} (${gb(choice.downloadBytes)}, ${choice.licence} licence) into Ollama's models folder and checks it: a short speed test and one tool call.`}{' '}
              It runs on this computer: free, and nothing leaves the PC.
            </p>
          ) : null}
          <OpenCodeNeeded o={o} />
          <div className="flex flex-wrap items-center gap-2.5">
            <Button data-testid="local-model-setup" disabled={!choice || blocked || (ollamaOffer ? !ollamaOffer.enoughSpace : false)} onClick={() => choice && void localModelActions.setup(choice.model)}>
              <Download aria-hidden="true" />
              {choice ? `${switching ? 'Switch to' : 'Set up'} ${choice.label}` : 'Choose a model'}
            </Button>
            {onNotNow ? (
              <Button data-testid="local-model-not-now" onClick={onNotNow} variant="ghost">
                Not now
              </Button>
            ) : null}
          </div>
        </>
      )}
      {error ? <InlineAlert message={error} title="Something went wrong" tone="error" /> : null}
      <Outcome o={o} />
    </div>
  );
}

function InstalledRow({ m, onRemove }: { m: InstalledModel; onRemove: () => void }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-3.5 py-2.5" data-testid={`local-model-installed-${m.name}`}>
      <span className="flex min-w-0 flex-col">
        <span className="text-sm font-semibold text-text">{m.name}</span>
        <span className="text-[13px] text-muted">
          {m.appCopy ? "The app's copy (it shares its model's files)" : gb(m.sizeBytes)}
          {m.inUse ? ' · in use by the hive' : ''}
        </span>
      </span>
      <Button aria-label={`Remove ${m.name}`} data-testid={`local-model-remove-${m.name}`} onClick={onRemove} size="sm" variant="outline">
        <Trash2 aria-hidden="true" />
        Remove
      </Button>
    </li>
  );
}

/** Settings → Local model: what runs, the hardware, check again, switch, remove, stop or start Ollama. */
export function LocalModelSetting() {
  const { overview: o } = useLocalModel();
  const [removing, setRemoving] = useState<InstalledModel | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!o) return <LocalModelOffer />;
  const current = o.current;
  const ollama = o.ollama;
  const confirmRemove = async (): Promise<void> => {
    if (!removing) return;
    setBusy(true);
    const err = await localModelActions.remove(removing.name);
    setBusy(false);
    setRemoveError(err);
    setRemoving(null);
  };
  return (
    <div className="flex flex-col gap-4" data-testid="local-model">
      {current ? (
        <div className="flex flex-col gap-1.5 rounded-2xl border border-line bg-surface p-4" data-testid="local-model-current">
          <p className="m-0 flex items-center gap-2 text-sm font-semibold text-text">
            <CircleCheck aria-hidden="true" className="size-4 text-st-done" />
            In use: {current.result.model}
            <span className="font-normal text-muted">({current.enabled ? 'on' : 'switched off in Connections'})</span>
          </p>
          <p className="m-0 text-[13px] text-muted">
            Last check {new Date(current.checkedAt).toLocaleString()}: about {current.result.check.tokensPerSecond} words a second
            {current.result.check.gpuShare !== null ? `, ${pct(current.result.check.gpuShare)} on the graphics card` : ''}, {current.result.contextLength.toLocaleString()} words of context,
            tool calls {current.result.check.toolCall ? 'work' : "don't work"}. The hive uses its copy {current.result.copy}.
          </p>
        </div>
      ) : (
        <p className="m-0 text-sm text-muted" data-testid="local-model-none">
          No local model is set up yet.
        </p>
      )}

      <div className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-4" data-testid="local-model-ollama">
        <p aria-live="polite" className="m-0 text-sm text-text" data-testid="local-model-ollama-status">
          {ollama.message}
          {ollama.status === 'running' && !ollama.canStop ? " It's your own Ollama, so the app never stops it." : ''}
        </p>
        {o.loaded.length ? (
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px] text-muted" data-testid="local-model-loaded">
            {o.loaded.map((l) => (
              <li key={l.name}>
                Loaded now: {l.name}, {gb(l.memoryBytes)} in memory, {pct(l.gpuShare)} on the graphics card and the rest in RAM.
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {ollama.canStart ? (
            <Button data-testid="local-model-ollama-start" onClick={() => void localModelActions.startOllama()} size="sm" variant="outline">
              <Play aria-hidden="true" />
              Start Ollama
            </Button>
          ) : null}
          {ollama.canStop ? (
            <Button data-testid="local-model-ollama-stop" onClick={() => void localModelActions.stopOllama()} size="sm" variant="outline">
              <Square aria-hidden="true" />
              Stop Ollama
            </Button>
          ) : null}
          <Button data-testid="local-model-recheck" onClick={() => void localModelActions.recheck()} size="sm" variant="outline">
            <RefreshCw aria-hidden="true" />
            Check again
          </Button>
        </div>
      </div>

      <LocalModelOffer switching={Boolean(current)} />

      {o.installed.length ? (
        <section aria-labelledby="local-model-installed-title" className="flex flex-col gap-2">
          <h3 className="m-0 text-sm font-semibold text-text" id="local-model-installed-title">
            Models in Ollama
          </h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="local-model-installed">
            {o.installed.map((m) => (
              <InstalledRow
                key={m.name}
                m={m}
                onRemove={() => {
                  setRemoveError(null);
                  setRemoving(m);
                }}
              />
            ))}
          </ul>
        </section>
      ) : null}
      {removeError ? <InlineAlert message={removeError} onDismiss={() => setRemoveError(null)} title="Couldn't remove the model" tone="error" /> : null}

      <Dialog
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        open={removing !== null}
      >
        <DialogContent closeLabel="Cancel" data-testid="local-model-remove-dialog">
          <DialogHeader>
            <DialogTitle>Remove {removing?.name}?</DialogTitle>
            <DialogDescription>
              {removing
                ? `${removing.appCopy ? "This is the app's copy; it shares its model's files." : `This frees about ${gb(removing.sizeBytes)} on this computer.`}${
                    removing.inUse ? ' The hive uses it: removing it removes the local model and its copy, and local work stops until you set one up again.' : ''
                  } Downloading it again later takes the same space and time.`
                : null}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => setRemoving(null)} variant="ghost">
              Keep it
            </Button>
            <Button data-testid="local-model-remove-confirm" disabled={busy} onClick={() => void confirmRemove()}>
              <Trash2 aria-hidden="true" />
              {busy ? 'Removing…' : 'Remove'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
