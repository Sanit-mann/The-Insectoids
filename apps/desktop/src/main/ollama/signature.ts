import { execFile } from 'node:child_process';
import path from 'node:path';

/**
 * Windows only (Phase 5 A3): the unpacked `ollama.exe` must carry a valid Authenticode signature from Ollama Inc.,
 * on top of the SHA-256 checks. Windows' own `Get-AuthenticodeSignature` reads it; Node has no API for it.
 *
 * Windows PowerShell is started directly (never through cmd.exe) with a fixed script; the file's path reaches it
 * through an environment variable, never inside the script text, so nothing in the path is ever read as code.
 * If the check can't run, the install stops (the guard fails closed).
 */

export const SIGNER = 'Ollama Inc.';

const SCRIPT =
  "$ErrorActionPreference='Stop'; $s = Get-AuthenticodeSignature -LiteralPath $env:INSECTOIDS_SIGNED_FILE; " +
  "Write-Output ($s.Status.ToString() + '|' + $s.SignerCertificate.Subject)";

export interface SignatureResult {
  ok: boolean;
  /** Plain words when not ok. */
  why: string | null;
}

/** Reads `Status|Subject` and decides: Valid, and the subject's CN and O are Ollama Inc. */
export function judgeSignature(output: string): SignatureResult {
  const line = output.trim().split(/\r?\n/).pop() ?? '';
  const bar = line.indexOf('|');
  const status = bar >= 0 ? line.slice(0, bar) : line;
  const subject = bar >= 0 ? line.slice(bar + 1) : '';
  if (status !== 'Valid') {
    return { ok: false, why: status === 'NotSigned' ? "Ollama's program isn't signed, so it wasn't installed." : `Ollama's program signature isn't valid (${status || 'unknown'}), so it wasn't installed.` };
  }
  const cn = /(?:^|,\s*)CN=([^,]+)/.exec(subject)?.[1]?.trim();
  const org = /(?:^|,\s*)O=([^,]+)/.exec(subject)?.[1]?.trim();
  if (cn !== SIGNER || org !== SIGNER) return { ok: false, why: `Ollama's program is signed by "${cn ?? 'someone unknown'}", not ${SIGNER}, so it wasn't installed.` };
  return { ok: true, why: null };
}

export type RunPowerShell = (script: string, env: NodeJS.ProcessEnv) => Promise<string>;

export const runPowerShell: RunPowerShell = (script, env) =>
  new Promise((resolve, reject) => {
    const root = env['SystemRoot'] || env['SYSTEMROOT'] || 'C:\\Windows';
    const exe = path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    execFile(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { env, timeout: 30_000, windowsHide: true }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout)),
    );
  });

export async function checkSignature(file: string, run: RunPowerShell = runPowerShell, env: NodeJS.ProcessEnv = process.env): Promise<SignatureResult> {
  let out: string;
  try {
    out = await run(SCRIPT, { ...env, INSECTOIDS_SIGNED_FILE: file });
  } catch (err) {
    return { ok: false, why: `Windows couldn't check Ollama's signature (${err instanceof Error ? err.message.split('\n')[0] : String(err)}), so it wasn't installed.` };
  }
  return judgeSignature(out);
}
