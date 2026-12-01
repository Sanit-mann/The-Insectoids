import { type IpcMainInvokeEvent, ipcMain } from 'electron';
import { OLLAMA_IPC, type OllamaState } from '@insectoids/shared';
import type { OllamaManager } from './ollama/manager';

export interface OllamaIpcDeps {
  ollama: OllamaManager;
  assertTrustedSender: (event: IpcMainInvokeEvent) => void;
}

/**
 * Ollama, found or fetched, over IPC (Phase 5 A3). Trusted sender only; nothing comes in from the window but the
 * call itself: what is downloaded, from where and into which folder is decided in main from the pinned release.
 * Every reply is the fresh state; progress reaches the window as `OLLAMA_IPC.changed`.
 */
export function registerOllamaIpc(d: OllamaIpcDeps): void {
  const o = d.ollama;
  const handlers: Record<string, () => OllamaState | Promise<OllamaState>> = {
    [OLLAMA_IPC.state]: () => o.state,
    [OLLAMA_IPC.recheck]: () => o.recheck(),
    [OLLAMA_IPC.fetch]: () => o.fetch(),
    [OLLAMA_IPC.cancel]: () => o.cancel(),
    [OLLAMA_IPC.start]: () => o.start(),
    [OLLAMA_IPC.stop]: () => o.stop(),
  };
  for (const [channel, fn] of Object.entries(handlers)) {
    ipcMain.handle(channel, async (event) => {
      d.assertTrustedSender(event);
      return fn();
    });
  }
}
