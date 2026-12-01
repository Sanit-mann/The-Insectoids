import { readFileSync } from 'node:fs';
import { MIN_OLLAMA_VERSION, compareOllamaVersions, parseOllamaVersion } from '@insectoids/shared';
import { describe, expect, it } from 'vitest';
import { PINNED_OLLAMA, buildFor, downloadBytes, parseSums } from './release';

/** The release's own sha256sum.txt as published for v0.40.13 (read 2026-12-01). */
const RECORDED_SUMS = readFileSync(new URL('./fixtures/ollama-v0.40.13-sha256sum.txt', import.meta.url), 'utf8');

describe('the pinned Ollama release', () => {
  it('is the version the app requires, MIT, from Ollama’s GitHub releases', () => {
    expect(PINNED_OLLAMA.version).toBe(MIN_OLLAMA_VERSION);
    expect(PINNED_OLLAMA.licence).toBe('MIT');
    expect(PINNED_OLLAMA.downloadBase).toBe(`https://github.com/ollama/ollama/releases/download/v${PINNED_OLLAMA.version}`);
    expect(PINNED_OLLAMA.runWithNode).toBeUndefined();
  });

  it('pins every archive with the SHA-256 the release’s own checksum list gives', () => {
    const sums = parseSums(RECORDED_SUMS);
    for (const build of Object.values(PINNED_OLLAMA.builds)) {
      for (const a of build.assets) {
        expect(a.sha256, a.name).toMatch(/^[0-9a-f]{64}$/);
        expect(sums.get(a.name), a.name).toBe(a.sha256);
        expect(a.bytes).toBeGreaterThan(100_000_000);
      }
    }
  });

  it('never pins the official installer or install scripts', () => {
    const names = Object.values(PINNED_OLLAMA.builds).flatMap((b) => b.assets.map((a) => a.name));
    expect(names.some((n) => /Setup\.exe|\.dmg$|install\.(ps1|sh)$|Ollama-darwin\.zip/.test(n))).toBe(false);
  });
});

describe('buildFor', () => {
  it('picks the portable archive for each system and processor', () => {
    expect(buildFor(PINNED_OLLAMA, 'win32', 'x64', false)?.assets.map((a) => a.name)).toEqual(['ollama-windows-amd64.zip']);
    expect(buildFor(PINNED_OLLAMA, 'win32', 'arm64', false)?.assets.map((a) => a.name)).toEqual(['ollama-windows-arm64.zip']);
    expect(buildFor(PINNED_OLLAMA, 'linux', 'x64', false)?.binary).toBe('bin/ollama');
    expect(buildFor(PINNED_OLLAMA, 'linux', 'arm64', false)?.assets.map((a) => a.name)).toEqual(['ollama-linux-arm64.tar.zst']);
    expect(buildFor(PINNED_OLLAMA, 'darwin', 'arm64', false)?.assets.map((a) => a.name)).toEqual(['ollama-darwin.tgz']);
    expect(buildFor(PINNED_OLLAMA, 'darwin', 'x64', true)?.assets.map((a) => a.name)).toEqual(['ollama-darwin.tgz']);
  });

  it('adds AMD’s ROCm libraries for a usable AMD card on Windows and Linux x64', () => {
    expect(buildFor(PINNED_OLLAMA, 'win32', 'x64', true)?.assets.map((a) => a.name)).toEqual(['ollama-windows-amd64.zip', 'ollama-windows-amd64-rocm.zip']);
    expect(buildFor(PINNED_OLLAMA, 'linux', 'x64', true)?.assets.map((a) => a.name)).toEqual(['ollama-linux-amd64.tar.zst', 'ollama-linux-amd64-rocm.tar.zst']);
    expect(buildFor(PINNED_OLLAMA, 'linux', 'arm64', true)?.assets.map((a) => a.name)).toEqual(['ollama-linux-arm64.tar.zst']);
  });

  it('has nothing for other systems or processors', () => {
    expect(buildFor(PINNED_OLLAMA, 'freebsd', 'x64', false)).toBeNull();
    expect(buildFor(PINNED_OLLAMA, 'win32', 'ia32', false)).toBeNull();
  });

  it('adds up the download size', () => {
    expect(downloadBytes(buildFor(PINNED_OLLAMA, 'win32', 'x64', true)!)).toBe(1_601_969_847 + 257_076_385);
  });
});

describe('parseSums and versions', () => {
  it('reads both "./name" and "*name" lines and skips the rest', () => {
    const m = parseSums(`${'a'.repeat(64)}  ./one.zip\r\n${'B'.repeat(64)} *two.tgz\nnot a line\n`);
    expect(m.get('one.zip')).toBe('a'.repeat(64));
    expect(m.get('two.tgz')).toBe('b'.repeat(64));
    expect(m.size).toBe(2);
  });

  it('compares Ollama versions as numbers', () => {
    expect(parseOllamaVersion('v0.40.19-rc1')).toEqual([0, 40, 19]);
    expect(parseOllamaVersion('banana')).toBeNull();
    expect(compareOllamaVersions('0.40.19', '0.40.13')).toBeGreaterThan(0);
    expect(compareOllamaVersions('0.9.0', '0.40.13')).toBeLessThan(0);
    expect(compareOllamaVersions('0.40.13', 'v0.40.13')).toBe(0);
    expect(compareOllamaVersions('nonsense', '0.1.0')).toBeLessThan(0);
  });
});
