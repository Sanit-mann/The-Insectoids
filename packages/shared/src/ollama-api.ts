import { z } from 'zod';

/**
 * Ollama, found or fetched (Phase 5 A3; Onboarding 08-D9). The local model runs in Ollama; the app either uses one
 * that is already here or, with the user's yes, fetches its own copy.
 *
 * - **Found:** an Ollama answering on 127.0.0.1:11434 (`/api/version`) is used as it is, when its version is at least
 *   `MIN_OLLAMA_VERSION`. The app never stops or changes an Ollama it didn't start. An Ollama program that is
 *   installed but not running can be started by the app (`ollama serve`, no shell), and is then stopped when the app quits.
 * - **Fetched** (only on the user's yes, after the offer named version, size, licence and folder): the pinned portable
 *   build from Ollama's GitHub release, resumed when interrupted, checked against the SHA-256 the app ships and the
 *   release's own `sha256sum.txt` (on Windows also the "Ollama Inc." signature), unpacked into the app's own folder
 *   and started as `ollama serve` on loopback only. No tray, no start with the computer, no self-update.
 * - **Updates:** a newer app pins a newer Ollama; the app's own older copy is then offered as an update.
 * - Models stay in Ollama's usual folder (`~/.ollama/models`), shared with any Ollama the user runs themselves.
 */

/** The oldest Ollama the app works with: the version it pins and is tested against. */
export const MIN_OLLAMA_VERSION = '0.40.13';

export const OllamaStatusSchema = z.enum([
  'checking',
  /** Answering and new enough: ready for models. */
  'running',
  /** Answering, but older than MIN_OLLAMA_VERSION: the user updates it (theirs) or the app fetches its own. */
  'too-old',
  /** An Ollama program is here but not running; the app can start it. */
  'stopped',
  /** No Ollama here: the offer to fetch one. */
  'missing',
  /** There is no portable Ollama build for this operating system and processor. */
  'unsupported',
  'downloading',
  'verifying',
  'unpacking',
  'starting',
  /** Something went wrong; `message` says what and what to do next. */
  'error',
]);
export type OllamaStatus = z.infer<typeof OllamaStatusSchema>;

/** Whose Ollama it is: the user's own install, or the copy the app fetched and runs. */
export const OllamaSourceSchema = z.enum(['user', 'app']);
export type OllamaSource = z.infer<typeof OllamaSourceSchema>;

/** What fetching Ollama means, shown before the user says yes. */
export const OllamaOfferSchema = z.object({
  version: z.string(),
  /** Download size in bytes (all archives together). */
  downloadBytes: z.number().int().nonnegative(),
  /** Space it takes once unpacked, in bytes (an estimate). */
  installedBytes: z.number().int().nonnegative(),
  licence: z.string(),
  /** Where it comes from: the GitHub release page. */
  source: z.string(),
  /** The folder it is unpacked into (the app's own). */
  folder: z.string(),
  /** Files that will be downloaded, by name. */
  files: z.array(z.string()),
  /** Free space where it goes, when known; and whether that is enough (download + unpacked + headroom). */
  freeBytes: z.number().int().nonnegative().nullable(),
  enoughSpace: z.boolean(),
});
export type OllamaOffer = z.infer<typeof OllamaOfferSchema>;

export const OllamaStateSchema = z.object({
  status: OllamaStatusSchema,
  source: OllamaSourceSchema.nullable(),
  /** The version found or running, when known. */
  version: z.string().nullable(),
  /** The server address the app uses (loopback). */
  url: z.string(),
  /** Set when the app can fetch Ollama: missing, too old (the app's own copy), or an older app copy to update. */
  offer: OllamaOfferSchema.nullable(),
  /** Download progress while downloading: bytes so far of the total. */
  progress: z.object({ received: z.number().nonnegative(), total: z.number().nonnegative() }).nullable(),
  /** The app may start the Ollama program found here (status 'stopped'). */
  canStart: z.boolean(),
  /** The app started this Ollama and may stop it (never one the user started). */
  canStop: z.boolean(),
  /** The state in plain words, with what to do next. */
  message: z.string(),
  checkedAt: z.number().nullable(),
});
export type OllamaState = z.infer<typeof OllamaStateSchema>;

export const OLLAMA_IPC = {
  state: 'ollama:state',
  /** Looks again (after the user installed, started or stopped Ollama themselves). */
  recheck: 'ollama:recheck',
  /** Downloads, checks, unpacks and starts the pinned Ollama: only on the user's yes to the offer. */
  fetch: 'ollama:fetch',
  /** Stops a download in progress (the partial file is kept, so it resumes next time). */
  cancel: 'ollama:cancel',
  start: 'ollama:start',
  stop: 'ollama:stop',
  /** main -> renderer: the state changed (payload: OllamaState). */
  changed: 'ollama:changed',
} as const;

/** `window.insectoids.ollama`. Every call resolves to the fresh state. */
export interface OllamaApi {
  state(): Promise<OllamaState>;
  recheck(): Promise<OllamaState>;
  fetch(): Promise<OllamaState>;
  cancel(): Promise<OllamaState>;
  start(): Promise<OllamaState>;
  stop(): Promise<OllamaState>;
  onChanged(listener: (s: OllamaState) => void): () => void;
}

/**
 * e2e only (INSECTOIDS_E2E=1): the base URL of a fake release server. The app reads the release it would pin from
 * `<base>/release.json` instead of the pinned table, downloads from that server, skips the Windows signature check,
 * and runs the fake `ollama` (a Node script in the archive) with Electron's Node.
 */
export const E2E_OLLAMA_RELEASE_ENV = 'INSECTOIDS_E2E_OLLAMA_RELEASE';
/** e2e only: the loopback address to use instead of 127.0.0.1:11434 (never the user's real Ollama). */
export const E2E_OLLAMA_HOST_ENV = 'INSECTOIDS_E2E_OLLAMA_HOST';

/** Ollama's versions as numbers, e.g. "0.40.19" or "v0.40.19-rc1" → [0, 40, 19]; null when it isn't one. */
export function parseOllamaVersion(v: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** a < b → negative, equal → 0, a > b → positive. Unreadable versions sort first. */
export function compareOllamaVersions(a: string, b: string): number {
  const pa = parseOllamaVersion(a);
  const pb = parseOllamaVersion(b);
  if (!pa || !pb) return (pa ? 1 : 0) - (pb ? 1 : 0);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
  return 0;
}
