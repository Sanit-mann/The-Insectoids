/**
 * The Ollama release the app pins (Phase 5 A3): the portable builds, never the official installer (which starts its
 * tray app through cmd.exe and updates itself).
 *
 * Pinned 2026-12-01: v0.40.13, published 2026-10-28 (the newest at least 14 days old when Phase 5 was planned), MIT.
 * Every SHA-256 below was read from GitHub's own asset digest and matched the release's `sha256sum.txt` the same day.
 * At download time the file must match the SHA-256 here, and the release's `sha256sum.txt` must list the same value.
 *
 * Sizes once unpacked are estimates: the Windows build was measured from an installed Ollama 0.40.19 on the
 * development PC (3.3 GB with its NVIDIA libraries); the others are scaled from their download sizes.
 */

export type ArchiveFormat = 'zip' | 'tgz' | 'tar.zst';

export interface OllamaAsset {
  name: string;
  bytes: number;
  sha256: string;
  format: ArchiveFormat;
}

export interface OllamaBuild {
  /** The main archive, then add-ons unpacked over it (AMD's ROCm libraries). */
  assets: OllamaAsset[];
  /** The program, relative to the unpacked folder. */
  binary: string;
  installedBytes: number;
}

export interface OllamaRelease {
  version: string;
  licence: string;
  /** The release page (shown in the offer). */
  page: string;
  /** Where its files are downloaded from: `${downloadBase}/${asset.name}`. */
  downloadBase: string;
  /** The release's checksum list, checked against the pinned SHA-256. */
  sumsName: string;
  /** e2e only: run the program with Electron's Node (the fake `ollama` is a script). */
  runWithNode?: boolean;
  builds: Partial<Record<BuildKey, OllamaBuild>>;
}

export type BuildKey = 'win32-x64' | 'win32-x64-rocm' | 'win32-arm64' | 'linux-x64' | 'linux-x64-rocm' | 'linux-arm64' | 'darwin-x64' | 'darwin-arm64';

const GB = 1000 ** 3;
const VERSION = '0.40.13';
const BASE = `https://github.com/ollama/ollama/releases/download/v${VERSION}`;

const asset = (name: string, bytes: number, sha256: string, format: ArchiveFormat): OllamaAsset => ({ name, bytes, sha256, format });

const WIN_X64 = asset('ollama-windows-amd64.zip', 1_601_969_847, '7afa38624fa62ee5d8293422d0ab084c1bb4603134c7f4dafce11a033b57cc19', 'zip');
const WIN_ROCM = asset('ollama-windows-amd64-rocm.zip', 257_076_385, '2ab082d5414d51ef4cd675543c976770743c90e3cad0d9deb540160ae3b25573', 'zip');
const WIN_ARM64 = asset('ollama-windows-arm64.zip', 215_929_275, '32324e770eef0416abb77e42a31a9d79bd752bd9c28582e422666ba24550d56c', 'zip');
const LINUX_X64 = asset('ollama-linux-amd64.tar.zst', 1_525_346_571, 'c9490e0f520be21271d969e6703f012268b1d39f8b70dd58854e5bfef7a75bb6', 'tar.zst');
const LINUX_ROCM = asset('ollama-linux-amd64-rocm.tar.zst', 1_052_345_675, '5b1b0a7a6370755a3472b1fb2a63e569a5b0114acef2a9067047bf8e5d98ecc1', 'tar.zst');
const LINUX_ARM64 = asset('ollama-linux-arm64.tar.zst', 1_582_415_903, '913d9a28da6da86d551ce4ca531457767bb14d511cbc1d5ca93e9b3b8b9a8666', 'tar.zst');
const DARWIN = asset('ollama-darwin.tgz', 186_689_993, 'bae29252232b9e1358cf5801a7d65a07442af18fb5467cb68c7fc3711f59c511', 'tgz');

export const PINNED_OLLAMA: OllamaRelease = {
  version: VERSION,
  licence: 'MIT',
  page: `https://github.com/ollama/ollama/releases/tag/v${VERSION}`,
  downloadBase: BASE,
  sumsName: 'sha256sum.txt',
  builds: {
    'win32-x64': { assets: [WIN_X64], binary: 'ollama.exe', installedBytes: 3.4 * GB },
    'win32-x64-rocm': { assets: [WIN_X64, WIN_ROCM], binary: 'ollama.exe', installedBytes: 4.0 * GB },
    'win32-arm64': { assets: [WIN_ARM64], binary: 'ollama.exe', installedBytes: 0.6 * GB },
    'linux-x64': { assets: [LINUX_X64], binary: 'bin/ollama', installedBytes: 3.4 * GB },
    'linux-x64-rocm': { assets: [LINUX_X64, LINUX_ROCM], binary: 'bin/ollama', installedBytes: 5.8 * GB },
    'linux-arm64': { assets: [LINUX_ARM64], binary: 'bin/ollama', installedBytes: 3.5 * GB },
    'darwin-x64': { assets: [DARWIN], binary: 'ollama', installedBytes: 0.5 * GB },
    'darwin-arm64': { assets: [DARWIN], binary: 'ollama', installedBytes: 0.5 * GB },
  },
};

/**
 * The build for this computer, or null when there is none. AMD graphics cards Ollama can use get the ROCm add-on
 * on Windows and Linux (x64); everything else gets the main archive (NVIDIA's libraries are in it).
 */
export function buildFor(release: OllamaRelease, platform: NodeJS.Platform, arch: string, amdGpu: boolean): OllamaBuild | null {
  const os = platform === 'win32' || platform === 'linux' || platform === 'darwin' ? platform : null;
  if (!os || (arch !== 'x64' && arch !== 'arm64')) return null;
  const key = `${os}-${arch}` as BuildKey;
  if (amdGpu && arch === 'x64' && os !== 'darwin') return release.builds[`${key}-rocm` as BuildKey] ?? release.builds[key] ?? null;
  return release.builds[key] ?? null;
}

export function downloadBytes(build: OllamaBuild): number {
  return build.assets.reduce((n, a) => n + a.bytes, 0);
}

/** Reads a `sha256sum` list ("<hex>  ./name" or "<hex> *name") into name → hex. */
export function parseSums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+[*]?(?:\.\/)?(\S.*)$/i.exec(line.trim());
    if (m) out.set(m[2]!.trim(), m[1]!.toLowerCase());
  }
  return out;
}
