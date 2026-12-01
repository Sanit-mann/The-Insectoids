import { type IpcMainInvokeEvent, ipcMain } from 'electron';
import { LOCAL_MODEL_IPC, type LocalModelOverview, type LocalModelResultMessage, OllamaModelNameSchema } from '@insectoids/shared';
import type { LocalModelService } from './local-model-service';

export interface LocalModelIpcDeps {
  service: LocalModelService;
  assertTrustedSender: (event: IpcMainInvokeEvent) => void;
}

/**
 * Settings → Local model and the setup offer over IPC (Phase 5 A5). Trusted sender only. Only a model name comes in,
 * and the service accepts only a model the table offers for this computer (setup) or one that is in Ollama (remove).
 */
export function registerLocalModelIpc(d: LocalModelIpcDeps): void {
  const s = d.service;
  const name = (arg: unknown): string => OllamaModelNameSchema.parse(arg);
  const handlers: Record<string, (arg: unknown) => Promise<LocalModelOverview | LocalModelResultMessage>> = {
    [LOCAL_MODEL_IPC.overview]: () => s.overview(),
    [LOCAL_MODEL_IPC.recheck]: () => s.recheck(),
    [LOCAL_MODEL_IPC.setup]: (arg) => s.setup(name(arg)),
    [LOCAL_MODEL_IPC.cancel]: () => s.cancel(),
    [LOCAL_MODEL_IPC.remove]: (arg) => s.remove(name(arg)),
  };
  for (const [channel, fn] of Object.entries(handlers)) {
    ipcMain.handle(channel, async (event, arg: unknown) => {
      d.assertTrustedSender(event);
      return fn(arg);
    });
  }
}
