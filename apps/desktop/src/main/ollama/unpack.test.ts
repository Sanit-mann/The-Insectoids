import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tarCommand, unpackArchive } from './unpack';

describe('tarCommand', () => {
  it('uses Windows’ own tar by full path, never one from PATH', () => {
    const c = tarCommand('C:\\a\\o.zip', 'zip', 'C:\\a\\out', 'win32', { SystemRoot: 'D:\\Win' });
    expect(c).toEqual({ file: 'D:\\Win\\System32\\tar.exe', args: ['-x', '-f', 'C:\\a\\o.zip', '-C', 'C:\\a\\out'], zstdPipe: false });
  });

  it('uses /usr/bin/tar on macOS and pipes .tar.zst through Node on Linux', () => {
    expect(tarCommand('/a/o.tgz', 'tgz', '/out', 'darwin', {}).file).toBe('/usr/bin/tar');
    expect(tarCommand('/a/o.tar.zst', 'tar.zst', '/out', 'linux', {})).toEqual({ file: 'tar', args: ['-x', '-f', '-', '-C', '/out'], zstdPipe: true });
    expect(tarCommand('/a/o.tgz', 'tgz', '/out', 'linux', {}).zstdPipe).toBe(false);
  });
});

/** The system's tar, as the app would run it (to build test archives). */
const systemTar = (): string => (process.platform === 'win32' ? join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe') : process.platform === 'darwin' ? '/usr/bin/tar' : 'tar');

describe('unpackArchive (real tar on this computer)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'insectoids-unpack-'));
    mkdirSync(join(dir, 'src', 'lib'), { recursive: true });
    writeFileSync(join(dir, 'src', 'ollama'), 'program');
    writeFileSync(join(dir, 'src', 'lib', 'runner.so'), 'library');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const check = (out: string): void => {
    expect(readFileSync(join(out, 'ollama'), 'utf8')).toBe('program');
    expect(readFileSync(join(out, 'lib', 'runner.so'), 'utf8')).toBe('library');
  };

  it('unpacks a .tgz', async () => {
    const archive = join(dir, 'o.tgz');
    execFileSync(systemTar(), ['-c', '-z', '-f', archive, '-C', join(dir, 'src'), '.']);
    const out = join(dir, 'out');
    mkdirSync(out);
    await unpackArchive(archive, 'tgz', out);
    check(out);
  });

  it.runIf(process.platform !== 'linux')('unpacks a .zip', async () => {
    const archive = join(dir, 'o.zip');
    execFileSync(systemTar(), ['-a', '-c', '-f', archive, '-C', join(dir, 'src'), 'ollama', 'lib']);
    const out = join(dir, 'out');
    mkdirSync(out);
    await unpackArchive(archive, 'zip', out);
    check(out);
  });

  it.runIf(process.platform !== 'darwin')('unpacks a .tar.zst', async () => {
    const tar = join(dir, 'o.tar');
    execFileSync(systemTar(), ['-c', '-f', tar, '-C', join(dir, 'src'), '.']);
    const archive = join(dir, 'o.tar.zst');
    writeFileSync(archive, zstdCompressSync(readFileSync(tar)));
    const out = join(dir, 'out');
    mkdirSync(out);
    await unpackArchive(archive, 'tar.zst', out);
    check(out);
  });

  it('explains a broken archive in words', async () => {
    const archive = join(dir, 'broken.tgz');
    writeFileSync(archive, 'this is not an archive');
    const out = join(dir, 'out');
    mkdirSync(out);
    await expect(unpackArchive(archive, 'tgz', out)).rejects.toThrow(/^Unpacking Ollama failed/);
  });
});
