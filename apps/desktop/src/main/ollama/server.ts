import { type ChildProcess, execFile, spawn } from 'node:child_process';
import path from 'node:path';

/**
 * Starting and stopping `ollama serve` (Phase 5 A3): spawned directly (no shell), listening on loopback only
 * (OLLAMA_HOST), never added to startup, and stopped by the app that started it. A start that fails is explained in
 * words from what Ollama printed (most often: another program already uses the port).
 */

export interface ServeSpec {
  /** The program, and the arguments before `serve` (e2e: Electron's Node and the fake script). */
  file: string;
  args: string[];
  /** Extra environment (OLLAMA_HOST and, for e2e, ELECTRON_RUN_AS_NODE). */
  env: NodeJS.ProcessEnv;
}

export interface ServerHandle {
  readonly pid: number | undefined;
  /** Resolves when the process has ended (for whatever reason). */
  readonly exited: Promise<number | null>;
  stop(): Promise<void>;
}

export type StartResult = { ok: true; handle: ServerHandle; version: string } | { ok: false; why: string };

export interface StartOptions {
  /** Asks the server for its version; null while it doesn't answer. */
  probe: () => Promise<string | null>;
  timeoutMs?: number;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

/** Turns Ollama's last words into plain advice. */
export function explainStartFailure(stderr: string, code: number | null, host: string): string {
  const port = host.split(':').pop();
  if (/address already in use|only one usage of each socket address|bind:/i.test(stderr)) {
    return `Another program is already using port ${port}, so Ollama couldn't start. If it's another Ollama, quit it or let the app use it (check again).`;
  }
  if (/permission denied|access is denied/i.test(stderr)) return "Ollama couldn't start: the computer refused permission. Check that the app's folder isn't blocked by security software.";
  const last = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0]?.slice(0, 200);
  return `Ollama stopped as it started (exit code ${code ?? 'unknown'})${last ? `: ${last}` : ''}.`;
}

function stopProcess(child: ChildProcess, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      resolve();
    };
    child.once('exit', done);
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 8_000);
    if (platform === 'win32' && child.pid) {
      // Ollama starts a runner process per loaded model; end the whole tree (taskkill, no shell).
      const root = env['SystemRoot'] || env['SYSTEMROOT'] || 'C:\\Windows';
      execFile(path.win32.join(root, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {
        if (child.exitCode === null) child.kill();
      });
    } else {
      child.kill('SIGTERM');
    }
  });
}

/** Starts the server and waits until it answers; never leaves a process behind when it fails. */
export async function startServer(spec: ServeSpec, host: string, o: StartOptions): Promise<StartResult> {
  const platform = o.platform ?? process.platform;
  const baseEnv = o.env ?? process.env;
  const env = { ...baseEnv, ...spec.env, OLLAMA_HOST: host };
  let child: ChildProcess;
  try {
    child = spawn(spec.file, [...spec.args, 'serve'], { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], detached: false });
  } catch (err) {
    return { ok: false, why: `Ollama couldn't be started (${err instanceof Error ? err.message : String(err)}).` };
  }
  let stderr = '';
  child.stderr?.on('data', (c: Buffer) => {
    stderr = (stderr + c.toString('utf8')).slice(-4000);
  });
  let spawnError: Error | null = null;
  const exited = new Promise<number | null>((resolve) => {
    child.once('error', (err) => {
      spawnError = err;
      resolve(null);
    });
    child.once('exit', (code) => resolve(code));
  });
  let ended = false;
  void exited.then(() => {
    ended = true;
  });
  const handle: ServerHandle = { pid: child.pid, exited, stop: () => stopProcess(child, platform, baseEnv) };

  const deadline = Date.now() + (o.timeoutMs ?? 30_000);
  while (Date.now() < deadline) {
    if (ended) {
      const err = spawnError as Error | null;
      if (err) return { ok: false, why: `Ollama couldn't be started (${err.message}).` };
      return { ok: false, why: explainStartFailure(stderr, child.exitCode, host) };
    }
    const version = await o.probe();
    if (version && !ended) return { ok: true, handle, version };
    await new Promise((r) => setTimeout(r, 250));
  }
  await handle.stop();
  const last = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0]?.slice(0, 200);
  return { ok: false, why: `Ollama didn't answer within ${Math.round((o.timeoutMs ?? 30_000) / 1000)} seconds, so it was stopped.${last ? ` It last said: ${last}` : ''}` };
}
