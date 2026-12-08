import { Moon, Palette, RotateCcw, Sun } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { MeaningSearchSettings } from '@/components/brain/MeaningSearch';
import { Switch } from '@/components/connections/Switch';
import { InlineAlert } from '@/components/kokonutui/inline-alert';
import { NotificationsSetting, StartWithComputerSetting } from '@/components/settings/Background';
import { BackupsSetting } from '@/components/settings/Backups';
import { ContainersSetting } from '@/components/settings/Containers';
import { LocalModelSetting } from '@/components/settings/LocalModel';
import { UpdatesSetting } from '@/components/settings/Updates';
import { BrainFolder, Checklist, PresetCards, WorkplaceFolder } from '@/components/setup/parts';
import { Button } from '@/components/ui/button';
import { loadSetup, refreshSetup, setupActions, useSetup } from '@/lib/setup-store';
import { UPDATES_HEADING_ID } from '@/lib/update-store';

function Section({ id, title, description, children }: { id: string; title: string; description?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h2 className="m-0 font-display text-lg font-semibold text-text" id={id}>
          {title}
        </h2>
        {description ? <p className="m-0 text-sm text-muted">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * Settings, Phase 1 minimal (App 07): the "finish setup" checklist with "Run setup again" (08-D1),
 * the safety preset (08-D7) and the Brain folder (01-D4). Theme stays in the top bar.
 */
export function SettingsScreen() {
  const { state, loading, loadError } = useSetup();
  const [restarting, setRestarting] = useState(false);
  // Checklist items get done elsewhere too (engines, providers, the sample goal): read them fresh on open.
  useEffect(() => {
    void refreshSetup();
  }, []);
  const [error, setError] = useState<string | null>(null);

  const rerun = async (): Promise<void> => {
    setRestarting(true);
    setError(null);
    const r = await setupActions.restart();
    setRestarting(false);
    if (!r.ok) setError(r.error);
  };

  if (!state) {
    return (
      <div className="mx-auto flex w-full max-w-[860px] flex-col gap-4 p-6">
        {loadError ? (
          <InlineAlert actions={[{ label: 'Try again', onClick: () => void loadSetup(), primary: true }]} message={loadError} title="Could not load settings" tone="error" />
        ) : loading ? (
          <div aria-busy="true" aria-label="Loading settings" className="flex flex-col gap-3" role="status">
            <div className="h-6 w-48 rounded bg-surface-2 motion-safe:animate-pulse" />
            <div className="h-24 w-full rounded-2xl bg-surface-2 motion-safe:animate-pulse" />
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[860px] flex-col gap-8 p-6">
      <Section
        description="What's done and what's left from setup. Items for later phases come alive as the app grows."
        id="settings-setup"
        title="Setup"
      >
        <Checklist items={state.checklist} />
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={restarting} onClick={() => void rerun()} variant="outline">
            <RotateCcw aria-hidden="true" />
            {restarting ? 'Opening setup…' : 'Run setup again'}
          </Button>
          <span className="text-sm text-muted">Your Brain, project and answers are kept.</span>
        </div>
        {error ? <InlineAlert message={error} onDismiss={() => setError(null)} title="Could not open setup" tone="error" /> : null}
      </Section>

      <Section
        description="One folder for the Brain, every project, and the hive's working copies. New projects are made in it; folders from elsewhere are copied in."
        id="settings-workplace"
        title="Workplace"
      >
        <WorkplaceFolder state={state} />
      </Section>

      <Section
        description="A free AI model that runs on this computer, so light work costs nothing and stays on the PC. Set it up, check it, switch or remove it here."
        id="settings-local-model"
        title="Local model"
      >
        <LocalModelSetting />
      </Section>

      <Section description="How much the hive may do on its own. It applies to new goals." id="settings-preset" title="Safety preset">
        <PresetCards compact value={state.preset} />
      </Section>

      <Section
        description="Where the hive's shared memory lives on this PC. It can't be moved while a goal is running."
        id="settings-brain"
        title="Brain folder"
      >
        <BrainFolder showNote={false} state={state} />
      </Section>

      <Section description="A copy of the Brain on this computer, every day. Nothing is uploaded." id="settings-backups" title="Backups">
        <BackupsSetting />
      </Section>

      <Section
        description="Lets the Brain find notes by meaning, not just by the same words. A small model runs on this PC; nothing about your Brain leaves it."
        id="settings-meaning"
        title="Meaning search"
      >
        <MeaningSearchSettings />
      </Section>

      <Section
        description="Scheduled work needs the computer awake. If it sleeps, missed runs happen once when it wakes up."
        id="settings-keep-awake"
        title="Keep awake"
      >
        <KeepAwakeSetting active={state.keepAwake.active} enabled={state.keepAwake.enabled} />
      </Section>

      <Section
        description="A quiet heads-up when the hive needs you while the app is in the background."
        id="settings-notifications"
        title="Notifications"
      >
        <NotificationsSetting enabled={state.notifications.enabled} />
      </Section>

      <Section
        description="Scheduled work runs only while the app is open. Closing the window keeps it in the tray."
        id="settings-start-with-computer"
        title="Start with my computer"
      >
        <StartWithComputerSetting
          available={state.startWithComputer.available}
          enabled={state.startWithComputer.enabled}
          message={state.startWithComputer.message}
        />
      </Section>

      <Section
        description="Run cards' commands in a throwaway Docker or Podman container instead of on this computer. Off unless you switch it on."
        id="settings-containers"
        title="Containers"
      >
        <ContainersSetting />
      </Section>

      <Section
        description="New versions of The Insectoids, when you want them. Nothing installs until you choose to restart."
        id={UPDATES_HEADING_ID}
        title="Updates"
      >
        <UpdatesSetting />
      </Section>

      <Section id="settings-theme" title="Theme">
        <p className="m-0 flex items-center gap-2 text-sm text-muted">
          <Palette aria-hidden="true" className="size-4" />
          Switch between dark and light with the sun/moon button in the top bar.
        </p>
      </Section>
    </div>
  );
}

/**
 * "Keep the computer awake while the hive works" (Cadence 05-D5; Phase 3 A2). Off by default because it costs
 * battery; when on, the computer may still sleep whenever the hive is idle. The state is always shown in words.
 */
function KeepAwakeSetting({ enabled, active }: { enabled: boolean; active: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Whether it's keeping the computer awake follows the hive: re-read shortly after the hive changes (main applies
  // it about half a second after each change).
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = window.insectoids.hive.onEvent((e) => {
      if (e.type !== 'changed' || timer) return;
      timer = setTimeout(() => {
        timer = null;
        void refreshSetup();
      }, 900);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [enabled]);
  const toggle = async (next: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    const r = await setupActions.setKeepAwake(next);
    setBusy(false);
    if (!r.ok) setError(r.error);
  };
  const Icon = active ? Sun : Moon;
  const status = !enabled
    ? 'Off: the computer sleeps as usual. Missed runs happen once when it wakes up.'
    : active
      ? 'On: keeping the computer awake now, because the hive is working.'
      : 'On: the hive is idle, so the computer may sleep as usual.';
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4" data-testid="keep-awake">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 max-w-[560px] text-sm text-text">
          Keep the computer awake while the hive is working. It uses more battery; the screen can still turn off.
        </p>
        <Switch checked={enabled} disabled={busy} label="Keep the computer awake while the hive works" onChange={(v) => void toggle(v)} />
      </div>
      <p aria-live="polite" className="m-0 flex items-center gap-2 text-sm text-muted" data-testid="keep-awake-status">
        <Icon aria-hidden="true" className="size-4" />
        {status}
      </p>
      {error ? <InlineAlert message={error} onDismiss={() => setError(null)} title="Could not change keep awake" tone="error" /> : null}
    </div>
  );
}
