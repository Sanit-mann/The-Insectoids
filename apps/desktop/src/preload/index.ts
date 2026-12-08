import { type IpcRendererEvent, contextBridge, ipcRenderer } from 'electron';
import {
  AppInfoSchema,
  BACKUP_IPC,
  type BackupApi,
  CONTAINER_IPC,
  type ContainerApi,
  ContainerStatusSchema,
  BRAIN_EXPORT_IPC,
  type BrainExportApi,
  ObsidianExportResultSchema,
  BackupResultSchema,
  BackupStateSchema,
  BrainAskEstimateSchema,
  BrainAskResultSchema,
  BrainDashboardViewSchema,
  BrainEditResultSchema,
  BrainGraphViewSchema,
  BrainHitViewSchema,
  BrainRecordViewSchema,
  BrainStatusSchema,
  BrainTimelineViewSchema,
  CasteViewSchema,
  BudgetsViewSchema,
  CadenceRunViewSchema,
  EngineInstallResultSchema,
  LibraryImportResultSchema,
  LibraryItemDetailSchema,
  LibrarySearchResultSchema,
  ChangesViewSchema,
  CodeLookupResultSchema,
  CommandResultSchema,
  DigestViewSchema,
  HIVE_IPC,
  IntegrationViewSchema,
  type HiveApi,
  type HivePush,
  HivePushSchema,
  HiveSnapshotSchema,
  IPC,
  type InsectoidsApi,
  PickProjectResultSchema,
  InitProjectResultSchema,
  CopyProjectResultSchema,
  WorkplaceViewSchema,
  SETUP_IPC,
  type SetupApi,
  SetupResultSchema,
  SampleEstimateSchema,
  StartSampleResultSchema,
  SetupStateSchema,
  OLLAMA_IPC,
  type OllamaApi,
  LOCAL_MODEL_IPC,
  type LocalModelApi,
  type LocalModelOverview,
  LocalModelOverviewSchema,
  LocalModelResultMessageSchema,
  type OllamaState,
  OllamaStateSchema,
  UPDATE_IPC,
  type UpdateApi,
  type UpdateState,
  UpdateStateSchema,
  SecretMetaSchema,
  ServiceTestResultSchema,
  VAULT_IPC,
  type VaultApi,
  PROVIDERS_IPC,
  ProviderResultSchema,
  ProviderTestResultSchema,
  ProviderViewSchema,
  type ProvidersApi,
  VaultResultSchema,
  VaultStatusSchema,
  WEBHOOK_IPC,
  type WebhookApi,
  WebhookInfoSchema,
  WebhookSecretResultSchema,
} from '@insectoids/shared';

/** Electron prefixes errors from main with "Error invoking remote method '…': Error: "; the UI shows plain words. */
async function invoke(channel: string, arg?: unknown): Promise<unknown> {
  try {
    return await ipcRenderer.invoke(channel, arg);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(message.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, ''), { cause: err });
  }
}

const hive: HiveApi = {
  snapshot: async () => HiveSnapshotSchema.parse(await invoke(HIVE_IPC.snapshot)),
  command: async (cmd) => CommandResultSchema.parse(await invoke(HIVE_IPC.command, cmd)),
  changes: async (req) => ChangesViewSchema.parse(await invoke(HIVE_IPC.changes, req)),
  brainSearch: async (req) => BrainHitViewSchema.array().parse(await invoke(HIVE_IPC.brainSearch, req)),
  brainRecord: async (id) => BrainRecordViewSchema.nullable().parse(await invoke(HIVE_IPC.brainRecord, id)),
  brainAsk: async (req) => BrainAskResultSchema.parse(await invoke(HIVE_IPC.brainAsk, req)),
  brainAskEstimate: async () => BrainAskEstimateSchema.parse(await invoke(HIVE_IPC.brainAskEstimate)),
  codeLookup: async (req) => CodeLookupResultSchema.parse(await invoke(HIVE_IPC.codeLookup, req)),
  brainGraph: async (req) => BrainGraphViewSchema.parse(await invoke(HIVE_IPC.brainGraph, req)),
  brainDashboard: async () => BrainDashboardViewSchema.parse(await invoke(HIVE_IPC.brainDashboard)),
  brainTimeline: async (req) => BrainTimelineViewSchema.parse(await invoke(HIVE_IPC.brainTimeline, req)),
  brainEdit: async (req) => BrainEditResultSchema.parse(await invoke(HIVE_IPC.brainEdit, req)),
  libraryCastes: async () => CasteViewSchema.array().parse(await invoke(HIVE_IPC.libraryCastes)),
  librarySearch: async (req) => LibrarySearchResultSchema.parse(await invoke(HIVE_IPC.librarySearch, req)),
  libraryItem: async (name) => LibraryItemDetailSchema.nullable().parse(await invoke(HIVE_IPC.libraryItem, name)),
  libraryImport: async () => LibraryImportResultSchema.parse(await invoke(HIVE_IPC.libraryImport)),
  budgets: async () => BudgetsViewSchema.parse(await invoke(HIVE_IPC.budgets)),
  cadenceRuns: async (req) => CadenceRunViewSchema.array().parse(await invoke(HIVE_IPC.cadenceRuns, req)),
  digest: async () => DigestViewSchema.parse(await invoke(HIVE_IPC.digest)),
  engineInstall: async (engineId) => EngineInstallResultSchema.parse(await invoke(HIVE_IPC.engineInstall, engineId)),
  pickProject: async () => PickProjectResultSchema.parse(await invoke(HIVE_IPC.pickProject)),
  // No path goes to main: it makes the folder it just offered a repository.
  initProject: async () => InitProjectResultSchema.parse(await invoke(HIVE_IPC.initProject)),
  dismissProjectOffer: async () => {
    await invoke(HIVE_IPC.dismissProjectOffer);
  },
  // Only the name goes to main; the folder is made inside the Workplace, nowhere else.
  newProject: async (name) => InitProjectResultSchema.parse(await invoke(HIVE_IPC.newProject, String(name))),
  copyProject: async () => CopyProjectResultSchema.parse(await invoke(HIVE_IPC.copyProject)),
  workplace: async () => WorkplaceViewSchema.parse(await invoke(HIVE_IPC.workplace)),
  onEvent: (listener) => {
    const handler = (_e: IpcRendererEvent, raw: unknown): void => {
      const parsed = HivePushSchema.safeParse(raw);
      if (parsed.success) listener(parsed.data as HivePush);
    };
    ipcRenderer.on(HIVE_IPC.event, handler);
    return () => {
      ipcRenderer.removeListener(HIVE_IPC.event, handler);
    };
  },
};

const setup: SetupApi = {
  state: async () => SetupStateSchema.parse(await invoke(SETUP_IPC.state)),
  pickBrainFolder: async () => SetupResultSchema.parse(await invoke(SETUP_IPC.pickBrainFolder)),
  useDefaultBrainFolder: async () => SetupResultSchema.parse(await invoke(SETUP_IPC.useDefaultBrainFolder)),
  pickWorkplace: async () => SetupResultSchema.parse(await invoke(SETUP_IPC.pickWorkplace)),
  useDefaultWorkplace: async () => SetupResultSchema.parse(await invoke(SETUP_IPC.useDefaultWorkplace)),
  setPreset: async (preset) => SetupResultSchema.parse(await invoke(SETUP_IPC.setPreset, preset)),
  setKeepAwake: async (enabled) => SetupResultSchema.parse(await invoke(SETUP_IPC.setKeepAwake, enabled)),
  setNotifications: async (enabled) => SetupResultSchema.parse(await invoke(SETUP_IPC.setNotifications, enabled)),
  setStartWithComputer: async (enabled) => SetupResultSchema.parse(await invoke(SETUP_IPC.setStartWithComputer, enabled)),
  saveAbout: async (input) => SetupResultSchema.parse(await invoke(SETUP_IPC.saveAbout, input)),
  finish: async () => SetupResultSchema.parse(await invoke(SETUP_IPC.finish)),
  restart: async () => SetupResultSchema.parse(await invoke(SETUP_IPC.restart)),
  sampleEstimate: async () => SampleEstimateSchema.parse(await invoke(SETUP_IPC.sampleEstimate)),
  startSample: async () => StartSampleResultSchema.parse(await invoke(SETUP_IPC.startSample)),
};

/** Vault and Services: keys go in once and never come back; replies are metadata only. */
const vault: VaultApi = {
  status: async () => VaultStatusSchema.parse(await invoke(VAULT_IPC.vaultStatus)),
  list: async () => SecretMetaSchema.array().parse(await invoke(VAULT_IPC.vaultList)),
  add: async (input) => {
    const raw = (await invoke(VAULT_IPC.vaultAdd, input)) as { ref?: unknown };
    const r = VaultResultSchema.parse(raw);
    const ref = SecretMetaSchema.shape.ref.safeParse(raw?.ref);
    return r.ok && ref.success ? { ...r, ref: ref.data } : r;
  },
  remove: async (ref) => VaultResultSchema.parse(await invoke(VAULT_IPC.vaultRemove, ref)),
  services: async () => IntegrationViewSchema.array().parse(await invoke(VAULT_IPC.servicesList)),
  saveService: async (i) => VaultResultSchema.parse(await invoke(VAULT_IPC.servicesSave, i)),
  setServiceEnabled: async (id, enabled) => VaultResultSchema.parse(await invoke(VAULT_IPC.servicesSetEnabled, { id, enabled })),
  removeService: async (id) => VaultResultSchema.parse(await invoke(VAULT_IPC.servicesRemove, id)),
  testService: async (id) => ServiceTestResultSchema.parse(await invoke(VAULT_IPC.servicesTest, id)),
};

/** API providers: metadata only; keys stay in the Vault and reach providers only through the broker. */
const providers: ProvidersApi = {
  list: async () => ProviderViewSchema.array().parse(await invoke(PROVIDERS_IPC.list)),
  save: async (p) => ProviderResultSchema.parse(await invoke(PROVIDERS_IPC.save, p)),
  setEnabled: async (id, enabled) => ProviderResultSchema.parse(await invoke(PROVIDERS_IPC.setEnabled, { id, enabled })),
  remove: async (id) => ProviderResultSchema.parse(await invoke(PROVIDERS_IPC.remove, id)),
  test: async (id) => ProviderTestResultSchema.parse(await invoke(PROVIDERS_IPC.test, id)),
};

/** Webhooks (Phase 3 A4): URLs and status only; "Copy secret" puts the secret on the clipboard in main, never here. */
const webhooks: WebhookApi = {
  info: async (cadenceId) => WebhookInfoSchema.parse(await invoke(WEBHOOK_IPC.info, cadenceId)),
  copySecret: async (cadenceId) => WebhookSecretResultSchema.parse(await invoke(WEBHOOK_IPC.copySecret, cadenceId)),
  newSecret: async (cadenceId) => WebhookSecretResultSchema.parse(await invoke(WEBHOOK_IPC.newSecret, cadenceId)),
};

/** Brain backups (Phase 3 A5): the folder, the copies in it, and restore into a new Brain folder. */
const backups: BackupApi = {
  state: async () => BackupStateSchema.parse(await invoke(BACKUP_IPC.state)),
  pickFolder: async () => BackupResultSchema.parse(await invoke(BACKUP_IPC.pickFolder)),
  useDefaultFolder: async () => BackupResultSchema.parse(await invoke(BACKUP_IPC.useDefaultFolder)),
  restore: async (file) => BackupResultSchema.parse(await invoke(BACKUP_IPC.restore, file)),
};

/** The Brain as an Obsidian vault (Phase 3 C2): main picks the folder; "Show folder" opens only the last export's. */
const brainExport: BrainExportApi = {
  exportObsidian: async (opts) => ObsidianExportResultSchema.parse(await invoke(BRAIN_EXPORT_IPC.exportObsidian, { includeArchived: opts?.includeArchived === true })),
  showFolder: async (path) => {
    await invoke(BRAIN_EXPORT_IPC.showFolder, path);
  },
};

/** Update checks (Phase 3 C4): main checks, downloads and restarts; the page only asks and listens. */
const updates: UpdateApi = {
  state: async () => UpdateStateSchema.parse(await invoke(UPDATE_IPC.state)),
  setEnabled: async (enabled) => UpdateStateSchema.parse(await invoke(UPDATE_IPC.setEnabled, enabled === true)),
  check: async () => UpdateStateSchema.parse(await invoke(UPDATE_IPC.check)),
  download: async () => UpdateStateSchema.parse(await invoke(UPDATE_IPC.download)),
  restartToUpdate: async () => UpdateStateSchema.parse(await invoke(UPDATE_IPC.restartToUpdate)),
  openRelease: async () => UpdateStateSchema.parse(await invoke(UPDATE_IPC.openRelease)),
  onChanged: (listener) => {
    const handler = (_e: IpcRendererEvent, raw: unknown): void => {
      const parsed = UpdateStateSchema.safeParse(raw);
      if (parsed.success) listener(parsed.data as UpdateState);
    };
    ipcRenderer.on(UPDATE_IPC.changed, handler);
    return () => {
      ipcRenderer.removeListener(UPDATE_IPC.changed, handler);
    };
  },
};

/** Ollama, found or fetched (Phase 5 A3): what is downloaded and from where is decided in main; the page only asks. */
const ollama: OllamaApi = {
  state: async () => OllamaStateSchema.parse(await invoke(OLLAMA_IPC.state)),
  recheck: async () => OllamaStateSchema.parse(await invoke(OLLAMA_IPC.recheck)),
  fetch: async () => OllamaStateSchema.parse(await invoke(OLLAMA_IPC.fetch)),
  cancel: async () => OllamaStateSchema.parse(await invoke(OLLAMA_IPC.cancel)),
  start: async () => OllamaStateSchema.parse(await invoke(OLLAMA_IPC.start)),
  stop: async () => OllamaStateSchema.parse(await invoke(OLLAMA_IPC.stop)),
  onChanged: (listener) => {
    const handler = (_e: IpcRendererEvent, raw: unknown): void => {
      const parsed = OllamaStateSchema.safeParse(raw);
      if (parsed.success) listener(parsed.data as OllamaState);
    };
    ipcRenderer.on(OLLAMA_IPC.changed, handler);
    return () => {
      ipcRenderer.removeListener(OLLAMA_IPC.changed, handler);
    };
  },
};

/** Settings → Local model and the setup offer (Phase 5 A5): only a model name goes to main. */
const localModel: LocalModelApi = {
  overview: async () => LocalModelOverviewSchema.parse(await invoke(LOCAL_MODEL_IPC.overview)),
  recheck: async () => LocalModelOverviewSchema.parse(await invoke(LOCAL_MODEL_IPC.recheck)),
  setup: async (model) => LocalModelOverviewSchema.parse(await invoke(LOCAL_MODEL_IPC.setup, String(model))),
  cancel: async () => LocalModelOverviewSchema.parse(await invoke(LOCAL_MODEL_IPC.cancel)),
  remove: async (name) => LocalModelResultMessageSchema.parse(await invoke(LOCAL_MODEL_IPC.remove, String(name))),
  onChanged: (listener) => {
    const handler = (_e: IpcRendererEvent, raw: unknown): void => {
      const parsed = LocalModelOverviewSchema.safeParse(raw);
      if (parsed.success) listener(parsed.data as LocalModelOverview);
    };
    ipcRenderer.on(LOCAL_MODEL_IPC.changed, handler);
    return () => {
      ipcRenderer.removeListener(LOCAL_MODEL_IPC.changed, handler);
    };
  },
};

/** Container mode (Phase 4 D1): the image download starts only from the user's click on the Containers settings. */
const containers: ContainerApi = {
  status: async () => ContainerStatusSchema.parse(await invoke(CONTAINER_IPC.status)),
  save: async (settings) => VaultResultSchema.parse(await invoke(CONTAINER_IPC.save, settings)),
  recheck: async () => ContainerStatusSchema.parse(await invoke(CONTAINER_IPC.recheck)),
  pullImage: async () => VaultResultSchema.parse(await invoke(CONTAINER_IPC.pullImage)),
};

// The only door from the UI to the main process. Every reply is validated.
const api: InsectoidsApi = {
  appInfo: async () => AppInfoSchema.parse(await invoke(IPC.appInfo)),
  brainStatus: async () => BrainStatusSchema.parse(await invoke(IPC.brainStatus)),
  hive,
  setup,
  vault,
  containers,
  providers,
  webhooks,
  backups,
  brainExport,
  updates,
  ollama,
  localModel,
};

contextBridge.exposeInMainWorld('insectoids', api);
