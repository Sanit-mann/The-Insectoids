import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress } from 'node:zlib';
import type { ArchiveFormat } from './release';

/**
 * Unpacks Ollama's archives with the operating system's own `tar`, started without a shell (Phase 5 A3):
 * - Windows: `%SystemRoot%\System32\tar.exe` (bsdtar, part of Windows since 10 1803) reads .zip, .tgz and .tar.zst.
 *   The full path is used so another `tar` on PATH (e.g. Git's) is never picked.
 * - macOS: `/usr/bin/tar` (bsdtar).
 * - Linux: `tar` from PATH (GNU tar). A .tar.zst is decompressed by Node and piped in, since GNU tar needs the
 *   separate `zstd` program for it.
 * Both tars refuse members with `..` or absolute paths by default, so nothing lands outside the folder.
 */

export interface TarCommand {
  file: string;
  args: string[];
  /** Node decompresses the archive and pipes it to tar's input. */
  zstdPipe: boolean;
}

export function tarCommand(archive: string, format: ArchiveFormat, dest: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): TarCommand {
  if (platform === 'win32') {
    const root = env['SystemRoot'] || env['SYSTEMROOT'] || 'C:\\Windows';
    return { file: path.win32.join(root, 'System32', 'tar.exe'), args: ['-x', '-f', archive, '-C', dest], zstdPipe: false };
  }
  const file = platform === 'darwin' ? '/usr/bin/tar' : 'tar';
  if (format === 'tar.zst' && platform !== 'darwin') return { file, args: ['-x', '-f', '-', '-C', dest], zstdPipe: true };
  // bsdtar and GNU tar both detect gzip; zip only matters on Windows and macOS (bsdtar reads it).
  return { file, args: ['-x', '-f', archive, '-C', dest], zstdPipe: false };
}

export class UnpackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnpackError';
  }
}

/** Runs the command; rejects with the tar's last error lines in words when it fails. */
export function unpackArchive(archive: string, format: ArchiveFormat, dest: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, timeoutMs = 15 * 60_000): Promise<void> {
  const cmd = tarCommand(archive, format, dest, platform, env);
  return new Promise((resolve, reject) => {
    const child = spawn(cmd.file, cmd.args, { windowsHide: true, stdio: [cmd.zstdPipe ? 'pipe' : 'ignore', 'ignore', 'pipe'] });
    let stderr = '';
    let settled = false;
    const fail = (msg: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      reject(new UnpackError(msg));
    };
    const timer = setTimeout(() => fail('Unpacking took too long and was stopped.'), timeoutMs);
    child.stderr?.on('data', (c: Buffer) => {
      stderr = (stderr + c.toString('utf8')).slice(-2000);
    });
    child.on('error', (err) => fail(`The system's tar program couldn't be started (${err.message}), so Ollama couldn't be unpacked.`));
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve();
      else {
        const last = stderr.trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 300);
        reject(new UnpackError(`Unpacking Ollama failed${last ? `: ${last}` : ` (tar exit code ${code ?? 'unknown'})`}.`));
      }
    });
    if (cmd.zstdPipe && child.stdin) {
      pipeline(createReadStream(archive), createZstdDecompress(), child.stdin).catch((err: unknown) =>
        fail(`The archive couldn't be read (${err instanceof Error ? err.message : String(err)}).`),
      );
    }
  });
}
