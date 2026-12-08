# Phase 5 "Local First": Implementation Plan

**Branch:** `phase-5-local-first` · **Started:** 2026-11-15 · **Spec:** [functions/10-build-roadmap.md](../../functions/10-build-roadmap.md) (Phase 5, D7), [functions/08-onboarding.md](../../functions/08-onboarding.md) (D9), [functions/02-hive.md](../../functions/02-hive.md) (D9, the Treasurer), [functions/04-connections.md](../../functions/04-connections.md)

**Goal:** a free model on the user's own computer does the work it can, so the paid engines are kept for the rest. It was the user's suggestion (2026-11-15). In the Phase 5 demo:
1. On a fresh setup, the app offers a free local model. With the user's yes, it gets Ollama, reads the computer's hardware, picks a model that runs well there, downloads it with progress, checks that it works, and adds it as a provider.
2. A goal runs with its light cards on the local model and its harder work on Claude Code; every run says which and why.
3. The Budgets screen and the "while you were away" digest show what the local model saved in tokens and money.

Like Phases 1–4, every step ends in something that works and is tested, and core services are built test-first. Nothing is downloaded without the user's yes, naming what, how big and its licence.

## Starting point (2026-11-15)

- **Already there (v0.0.4):**
  - **Setup wizard:** its Engines step only tells the user to install Ollama by hand (`SetupWizard.tsx`). The install dialog (`EngineInstall.tsx` → `main/engine-install.ts`) shows the exact command, runs it without a shell on a yes, and streams its output.
  - **Providers:** an Ollama preset (`127.0.0.1:11434/v1`) lists models through the OpenAI-style `/v1/models`. Nothing calls Ollama's own API (`/api/tags`, `/api/pull`, `/api/show`, `/api/ps`). Providers have no context length or tool check; OpenCode's config assumes tools and 128K context for every model.
  - **Routing:** the Treasurer sends light work to a free local model first: the Scout, Ask the Brain, and low-priority cards on their first try. Retries and harder work go to stronger engines. The learning router records outcomes per engine, tier and effort, not per model.
  - **Reusable pieces:**
    - meaning search's model download (resume, stall timeout, SHA-256 check, progress);
    - the container image pull (line progress, cancel);
    - the update checker's progress;
    - the fake Ollama server in `providers.spec.ts`.
  - **Missing:** no hardware detection anywhere, and nothing shows savings.
- **On this computer:**
  - **Hardware:** an RTX 4070 Laptop GPU (8 GB), 31 GB RAM, Windows 11.
  - **Ollama:** 0.40.11 is installed (by the user, how is unknown), with `qwen3:8b`, `qwen3-8b-16k` and `flint:40b`.
  - **`flint:40b` checked by hand (2026-11-15):** it writes about 30–40 tokens a second and reads about 300, split 74% RAM / 26% GPU, with a ~30 s first load.
- **About Ollama itself** (researched 2026-11-15, sources in the step notes below):
  - **Releases and licence:** MIT; releases come several times a week. The newest at least 14 days old is **v0.40.13** (2026-10-28). Every release publishes `sha256sum.txt`, and GitHub gives each file a SHA-256 digest too.
  - **The official Windows installer doesn't fit our rules:** after installing, it starts its tray app through `cmd.exe`, and the app updates itself. That breaks the no-shell rule and the pinned version.
  - **The portable archives do fit:** Windows `ollama-windows-amd64.zip` (~1.6 GB with NVIDIA libraries), Linux `ollama-linux-<arch>.tar.zst` (~1.5 GB) and macOS `ollama-darwin.tgz` (~190 MB, CLI only). They run as `ollama serve`, spawned directly, with no tray, no autostart and no self-update.
  - **Models can't be pinned by version:** they are pulled by name and tag. What the app can pin is the digest Ollama reports after the pull.

## Steps

### Milestone A: A local model, set up for the user

| Step | What | Where | Done when |
|---|---|---|---|
| A1 | **Hardware check** (plain code, nothing leaves the computer): graphics card and its memory, RAM, free disk space, operating system and CPU type.<br>• NVIDIA: `nvidia-smi`, spawned without a shell.<br>• Windows: the display adapter's registry `qwMemorySize`, not WMI's `AdapterRAM`, which stops at 4 GB.<br>• AMD on Linux: `mem_info_vram_total` in sysfs.<br>• Apple Silicon: shared memory from `hw.memsize`.<br>• Free disk space: `fs.statfs`.<br>Every source is optional; the result says what it couldn't read. | `desktop` (main), `shared` | Unit tests with recorded outputs from each source (NVIDIA, AMD, Apple, no GPU, a tool missing, a 4 GB WMI cap); a real check on this PC matches the RTX 4070 and 8 GB |
| A2 | **The model table:** a list the app ships, mapping hardware to one tool-capable model.<br>• Each entry: name and tag, download size, licence, the memory it needs, which tier of work it takes, and a "checked by a person" flag (like the engine presets).<br>• Only models at least 14 days old, with an open licence, that report the `tools` capability.<br>• Prefers models that fit the graphics memory, then mixture-of-experts models that split well with RAM.<br>• Entries are checked on this PC where they fit; others stay "untested" until someone runs them.<br>• A plain-words reason for the pick ("fits your 8 GB graphics card and 31 GB RAM"). | `harness` (pure code) | Unit tests: every tier of hardware gets a sensible pick, a smaller fallback and a reason; too little disk space or memory → no pick, with why |
| A3 | **Ollama, found or fetched:**<br>• **Found:** a running Ollama on `127.0.0.1:11434` (`/api/version`) is used as it is, if its version is new enough.<br>• **Fetched** (the user's yes, naming version, size, licence and where it goes): the pinned portable archive is downloaded from GitHub with resume and progress, and checked against both `sha256sum.txt` and GitHub's digest (on Windows also the `Ollama Inc.` signature). It is unpacked into the app's own folder and started as `ollama serve` on loopback only, without a shell. The app starts it when needed, stops it when it quits, and never adds it to startup.<br>• **Updates:** the app's own updates bring a newer pinned Ollama. | `desktop` (main), `workspace`-style process code | Unit tests: checksum mismatch refuses, an interrupted download resumes, a version too old asks to update, a server that won't start explains why; e2e with a fake release server and a fake `ollama` |
| A4 | **The model, pulled and checked:**<br>• `/api/pull` with streamed progress and cancel. Afterwards the digest is recorded and `/api/show` must list `tools`.<br>• The app makes its own copy with the context length set for this computer (`/api/create`, e.g. `insectoids-flint-40b` with 32K), since OpenAI-style calls can't set it.<br>• **The check:** a short speed test and one tool call. `/api/ps` then shows the GPU/RAM split.<br>• **Fallbacks:** too slow → offer the next smaller model from the table; failing → say so in words and keep nothing half-done. | `desktop` (main), `harness` | Unit tests against a fake Ollama API (pull progress, missing `tools`, slow answers, errors); a real pull and check on this PC with the user's yes |
| A5 | **Wired in:**<br>• The local model becomes the Ollama provider, with its context length and tool support stored. OpenCode's config uses them instead of the fixed 128K.<br>• OpenCode must be installed (npm); the step installs it with the existing consent dialog when it's missing.<br>• **Setup:** the Engines step makes the offer, with sizes. "Not now" puts it on the finish-setup checklist.<br>• **Settings → Local model:** what's running, the hardware found, the GPU/RAM split, check again, switch model, remove a model (with its size), stop or start Ollama. | `desktop` (main, renderer), `shared`, `harness` | e2e with the fake Ollama: the whole setup flow, "not now", switching and removing; axe in both themes |

### Milestone B: The right work goes local, and the savings show

| Step | What | Where | Done when |
|---|---|---|---|
| B1 | **Which work goes local:**<br>• The model table's tier decides what a model may take (e.g. a strong local model may take normal-priority documentation and test cards, not only low-priority ones).<br>• The learning router also learns per model, not only per engine, so a weak result sends that kind of work back to the paid engines on its own.<br>• The Queen and Inspector stay on paid engines. | `harness` | Unit tests: routes by tier, learning moves work away after failures, retries never go back to the local model |
| B2 | **Savings shown:**<br>• Each local run is priced at what the paid route would have cost (the route the Treasurer would otherwise have picked), counted as "saved".<br>• Budgets gets a "Saved by your local model" figure (tokens and money, per day and per goal), and the digest gets one line.<br>• Estimates are marked as estimates. | `harness`, `brain`, `desktop` | Unit tests for the arithmetic; e2e: after a scripted goal with local runs, Budgets and the digest show the saving |

### Milestone C: Release

| Step | What | Where | Done when |
|---|---|---|---|
| C1 | **Phase 5 demo** (the goal at the top) on this PC, with a throwaway setup: the local model offered, picked, pulled or found, checked and used for a goal's light cards, then the savings shown. Claude Code runs need a cost estimate and the user's yes first | — | All three parts pass end to end |
| C2 | **Release v0.0.5**, then merge into main, as before | CI | Draft release checked and published by the user |

## Decisions for the user

Decided 2026-11-15: the user chose the recommended answer to all four. Ollama comes as the pinned portable version run by the app. Models go in Ollama's usual folder. Light work goes local first, then widens by tier and learning. The candidate model table is accepted, each entry still checked before it ships.

The questions as asked:

1. **How the app gets Ollama when it isn't installed:**
   - **(a) recommended:** the pinned portable version, checked twice and run by the app (no tray, no autostart, no self-update).
   - **(b)** Ollama's official installer, which breaks the no-shell rule and updates itself.
   - **(c)** only show the download page.
   
   An Ollama that's already installed (like this PC's) is used as it is.
2. **Where models are stored:** Ollama's usual folder (`~/.ollama`), shared with any Ollama the user runs themselves (recommended: nothing is downloaded twice), or inside the app's own data folder (removed with the app).
3. **The first model table:** candidates from the 2026-11-15 research, by hardware. Each still has to pass the check (A2, A4):
   - no usable graphics card: a small 4B model;
   - 6–8 GB graphics memory: `qwen3:8b` today, and `mimo-v2.6:9b` once it is 14 days old (around 2026-11-22);
   - 8 GB with 32 GB RAM: `flint:40b` (already checked by hand here);
   - 16 GB: a 24B coder;
   - 24 GB or more: `qwen3-coder:30b` or `qwen3.8:27b`.
4. **What may go local at first:** today's light work only (the Scout, Ask the Brain, low-priority cards), widening only by the model's tier and what the learning router sees (recommended), or also normal-priority documentation and test cards from the start.

## Not in Phase 5 (by design)

- LM Studio or other local servers set up by the app (they can still be added as providers by hand).
- Bundling Node or OpenCode inside the app (OpenCode still needs npm on the computer).
- Fine-tuning or training local models.
- Calendar and mail through Google sign-in (set aside in Phase 4).

## Progress

- **Started 2026-11-15:** branch `phase-5-local-first` created from `main` at v0.0.4 + the Phase 5 roadmap entry (`2fd4fee`). This plan was written from the user's suggestion (08-D9), a map of the existing setup, provider and routing code, and research on installing Ollama safely (portable archives, checksums, the HTTP API, hardware detection without new dependencies).
- **A1 Hardware check: done (2026-11-15).**
  - **What was built:** the contract `packages/shared/src/hardware-api.ts` (`HardwareInfo`, `GpuInfo`) and the check `apps/desktop/src/main/hardware.ts`.
  - **Checks:** unit tests 1426 pass, 7 skipped; lint and typecheck are clean. There was no e2e run: nothing on screen or over IPC changed yet. The check is wired into setup and Settings in A5.
  - **What it reads,** with plain code, every program started without a shell:
    - NVIDIA: `nvidia-smi` for name, memory, compute capability and driver.
    - Windows: the display adapters' registry entries through `reg.exe` (names, plus `qwMemorySize` with the older `MemorySize` as a fallback). WMI's `AdapterRAM` is not used: it stops at 4 GB.
    - Linux: `/sys/class/drm` (vendor, AMD graphics memory).
    - Apple silicon: the shared memory. Intel Macs are told models run on the processor.
    - RAM and CPU from Node; free space with `fs.statfs` at Ollama's models folder, or the nearest folder that exists.
  - **What it decides per card:** whether Ollama can use it, with the reason in words.
    - NVIDIA: compute capability 5.0+, and driver 550+ (570+ for 5.0–6.2).
    - AMD: the RX 7600 and newer and the PRO W7500–W7900 are supported; others are "unknown".
    - Built-in graphics (AMD Radeon Graphics, Intel UHD) are never used.
    - Virtual display adapters are left out.
  - **Results:** cards come back best first. Every source that can't be read becomes a plain-words note, and the rest still counts. `hardwareSummary` gives one line for the UI.
  - **The real check on this PC** (opt-in test, `INSECTOIDS_REAL_HARDWARE=1`): "NVIDIA GeForce RTX 4070 Laptop GPU with 8 GB, 31 GB RAM, 562 GB free". The RTX 4070 is usable (compute capability 8.9, driver 616.92); the Radeon built into the Ryzen 9 7940HS is set aside. No notes; about 0.1 s.
  - **Tests:** recorded outputs from this PC, plus Linux AMD (a card and a built-in chip), NVIDIA over sysfs, Apple silicon, an Intel Mac, old NVIDIA cards and drivers, `[N/A]` fields, registry QWORD/DWORD/binary values, virtual adapters, no `nvidia-smi`, nothing readable at all, and `OLLAMA_MODELS`.
- **A2 Model table: done (2026-11-15).**
  - **What was built:** `packages/harness/src/local/models.ts` (`LOCAL_MODELS`, `pickLocalModel`, `placeModel`), pure code. `primaryGpu` moved to `shared` so the main process and the harness share one definition.
  - **Checks:** unit tests 1438 pass, 7 skipped; lint and typecheck are clean. No e2e: nothing on screen yet.
  - **Measured on this PC first** (local runs, nothing spent):
    - Ollama put only 5.9 GB of a model on the 8 GB card.
    - `qwen3:8b` holds 7.3 GB at 16K context (80% on the card) and 9.6 GB at 32K.
    - `flint:40b` holds 21.6 GB at both 16K and 32K (23–26% on the card).
    - Both list `tools` in `/api/show`.
  - **The table** (decided 2026-11-15), each entry with:
    - Ollama tag, maker, licence (Apache-2.0 or MIT), download size, memory at its context length, design (dense or mixture-of-experts);
    - rank, tier of work, date listed, and "checked by a person" with the pulled digest.
  - **The entries:**
    - `flint:40b` and `qwen3:8b`: checked here.
    - `qwen3-coder:30b`, `devstral:24b` and `qwen3:4b`: untested, memory estimated.
    - `mimo-v2.6:9b`: untested, and it qualifies on 2026-11-22 under the 14-day rule.
    - `qwen3.8:27b` stays out until its licence is confirmed (Ollama's page doesn't state it).
  - **The pick:** the best-ranked model that fits.
    - Ollama really uses about 90% of the card minus 1.5 GB.
    - The system keeps at least 6 GB or a quarter of RAM.
    - Mixture-of-experts models may split with RAM; dense models only with 75% or more on the card.
    - With no usable card, small models only. Apple silicon gets about two thirds of its shared memory.
    - The download plus 2 GB (plus Ollama when it's missing) must fit the free disk.
    - The result: a reason in words, a smaller fallback, every option, the models still waiting (with the date they qualify), or why nothing fits.
  - **On this PC:** `flint:40b`, split 26% card / 74% RAM, close to what Ollama really did. Fallback `qwen3:8b` (78% on the card, measured 80%).
  - **Tests:** this PC, 8 GB with 16 GB RAM, 24 GB with 64 GB, a 12 GB card on either side of the 14-day boundary, no usable card, too little RAM, an NVIDIA card Ollama may not use, Apple silicon 36 and 16 GB, too little disk (with and without Ollama to fetch), unknown free space, the dense 75% rule, and the table's own rules.
- **A3 Ollama, found or fetched: done (2026-12-01).**
  - **What was built:** the contract `packages/shared/src/ollama-api.ts` (`OllamaState`, the offer, `MIN_OLLAMA_VERSION`, IPC) and `apps/desktop/src/main/ollama/`: `release.ts` (the pinned table), `download.ts`, `unpack.ts`, `signature.ts`, `server.ts` and `manager.ts` (`OllamaManager`), with `ollama-ipc.ts` and `window.insectoids.ollama` in the preload. Nothing on screen yet: setup and Settings use it in A5.
  - **Checks:** unit tests 1499 pass, 10 skipped (opt-in real checks); lint and typecheck are clean. e2e: 234 passed, 8 skipped, 1 failed: the digest's "overnight" test, which then passed 3/3 alone (with the rest of `digest.spec.ts`, 15/15), so a timing flake under load; the new `ollama.spec.ts` passes 5/5. `pnpm` isn't on this PC's PATH (Node 26 has no corepack), so the same tools ran from `node_modules/.bin`.
  - **The pin:** Ollama **v0.40.13** (2026-10-28, MIT). The SHA-256 of every portable archive was read from GitHub's asset digest and matched the release's `sha256sum.txt` (kept as a test fixture). Only the portable archives are pinned: never `OllamaSetup.exe`, the `.dmg` or the install scripts. `MIN_OLLAMA_VERSION` is the pinned version, the one the app is tested against.
  - **Found:** an Ollama answering on `127.0.0.1:11434` is used as it is when new enough, and never stopped by the app. Too old: the user is asked to update their own (no download offered for it). Something else answering there is named. Beyond the plan: an Ollama that is installed but not running (the user's usual folder or PATH) can be started by the app, which then stops it when it quits.
  - **Fetched**, only from `fetch()` (the user's yes; A5 shows the offer: version, download and unpacked size, licence, release page, folder, free space):
    - each archive downloads to `<userData>/ollama/downloads/` with resume (Range), a 60 s stall stop, cancel and progress; only https from GitHub's release hosts, also after redirects;
    - the release's `sha256sum.txt` must list the pinned SHA-256 (checked before downloading), and the file must match it (a mismatch is deleted);
    - deviation from the plan: GitHub's API digest is checked when pinning, not at download time (no extra host, no API rate limit at run time); the pinned value already came from it;
    - unpacked with the system's own tar, no shell (`%SystemRoot%\System32\tar.exe` on Windows; `/usr/bin/tar` on macOS; GNU tar on Linux with Node decompressing `.tar.zst`) into `<version>.unpacking`, renamed into place only after every check;
    - Windows: `ollama.exe` must have a valid Authenticode signature with CN and O "Ollama Inc." (Windows PowerShell's `Get-AuthenticodeSignature`, started directly with a fixed script; the path goes in through an environment variable; fails closed);
    - AMD cards Ollama can use get the ROCm add-on (Windows and Linux x64); disk space must fit download + unpacked + 1 GB.
  - **Running:** `ollama serve` spawned without a shell with `OLLAMA_HOST=127.0.0.1:11434`; no tray, no startup entry, no self-update. A start that fails is explained (port taken, permission, its last line, or no answer in 30 s, after which it is stopped). Stopping ends the whole process tree on Windows (`taskkill /T`). Quitting the app waits for the Ollama it started to stop. Nothing is looked for or started at app start; `ensureRunning()` is there for A4/A5.
  - **Updates:** a newer app pins a newer version; the app's own older copy is then "too old" with the update offered, and is removed once the new one is in place.
  - **A2 follow-up:** the model pick now counts a missing Ollama as 3.4 GB (unpacked), not its 1.6 GB download.
  - **Tests:** checksum mismatch refuses and deletes; a disagreeing checksum list refuses before downloading; an interrupted download resumes with `bytes=N-`; a server that ignores Range starts over; too large, stalled, cancelled and redirected-away downloads; versions too old (the user's running one, the user's installed one, the app's own); a server that won't start (port taken, exits, never answers, missing program); signature judgement (and that the path never enters the script); real tar on this PC for .tgz, .zip and .tar.zst; the pinned table against the recorded checksum list.
  - **e2e** (fake release server and a fake `ollama` script run with Electron's Node, on a free loopback port, never 11434): offer, fetch, run, stop, start, and quitting stops it; an interrupted download resumes; a checksum mismatch installs nothing; a failed start is explained; a running Ollama is used and left running, one too old asks for an update.
  - **The real check on this PC** (opt-in test, `INSECTOIDS_REAL_OLLAMA=1`, read only): "Ollama 0.40.19 is running on this computer. The app uses it as it is." Its `ollama.exe` passes the signature check (Ollama Inc.). The 1.6 GB archive itself was not downloaded here: this PC already has Ollama, so the fetch path is checked against the fake release only. A real fetch can be tried on a computer without Ollama, with the user's yes.
- **A4 The model, pulled and checked: done (2026-12-01).**
  - **What was built:** the contract `packages/shared/src/local-model-api.ts` (`LocalModelState`, the result and its check), the judging code `packages/harness/src/local/check.ts` (pure: speed limits, the tool-call verdict, the copy's name, the next smaller model, the graphics card share), and `apps/desktop/src/main/ollama/local-model.ts` (`LocalModelSetup`) against Ollama's own API. As with A1 and A2, nothing calls it from the window yet: A5 adds the IPC, setup and Settings.
  - **Checks:** unit tests 1522 pass, 11 skipped (opt-in real checks); lint and typecheck are clean. No e2e run: nothing on screen or over IPC changed.
  - **What a setup does** (only when called, after the user's yes to the model):
    - Ollama is started when needed (A3's `ensureRunning`); a model already in Ollama is not downloaded again;
    - `/api/pull` with streamed progress over every layer, cancel, and a 2-minute stall stop; Ollama's errors in words (not in its library, no disk space, no connection, too little memory);
    - Ollama's id for the model is recorded and compared with the table's checked digest (a different build is said, not refused);
    - `/api/show` must list `tools`;
    - the app's copy (`insectoids-<model>`, e.g. `insectoids-qwen3-8b`) is made with `/api/create` and `num_ctx` from the table;
    - **the check:** a one-word warm-up loads the model (its load time), then a speed test (about 2,500 tokens to read, 160 to write; at least 8 written and 60 read a second), `/api/ps` while it's loaded (memory and graphics card share), then one tool call (`add_numbers` 17 + 25), which also unloads it;
    - thinking models get `think: false` for the check.
  - **Outcomes:** ready; too slow (kept, since it works, with the next smaller model offered); failed (in words, with the next smaller model offered; the app's copy is removed, and the model too when this setup downloaded it; a model the user already had is never removed); cancelled (the copy is removed, a finished download is kept, an unfinished one is left to Ollama).
  - **Tests** against a fake Ollama API with the real shapes: the whole flow and its order, progress, a model already there, a build that isn't the checked one, no `tools`, a wrong tool call, slow answers, a model that never answers, pull errors (not found, cut off, stalled), cancel during the pull and during the test, Ollama not running or not answering, one setup at a time.
  - **This computer changed since 2026-11-15** (found during the real check): it now has an **NVIDIA GeForce RTX 4080 Laptop GPU (12 GB)** with Intel UHD 770 built in, a 24-thread processor, 32 GB RAM and 716 GB free, and Ollama 0.40.19 was installed fresh on 2026-11-29 with no models. The November measurements in the model table (A2) and in "Starting point" are from the earlier RTX 4070 (8 GB) PC. A1's opt-in check reads the new one correctly; on it the table picks `flint:40b` (43% on the card), with `mimo-v2.6:9b` (untested) as the fallback.
  - **The real pull and check on this PC** (opt-in test, `INSECTOIDS_REAL_MODEL=qwen3:8b`, with the user's yes to the 5 GB download): pulled 4.9 GB with progress; digest `500a1f067a9f`, the same build checked in November; `completion`, `tools` and `thinking` listed; copy `insectoids-qwen3-8b` at 16K context, 7.5 GB in memory, all of it on the graphics card; the tool call worked.
    - **A finding fixed on the way:** the first run timed the first answer straight after the model's first-ever load and measured 10 words a second written and 82 read. Measured directly afterwards it was 47–59 written and about 1,800 read, also from a cold start. The check now loads the model with a warm-up first. Rerun (no download): **55.4 words a second written, 2,917 read, 4.1 s load, 100% on the graphics card, tool call right: ready.**
    - `qwen3:8b` and `insectoids-qwen3-8b` are left in Ollama for A5.
- **A5 Wired in: done (2026-12-01).**
  - **What was built:**
    - contract: `local-model-api.ts` gains the overview, the options, the installed models and `LOCAL_MODEL_IPC`; `providers-api.ts` gains `limits` (context length, tools) and `managed: 'local-model'` with `LOCAL_MODEL_PROVIDER_ID`; the setup checklist gains `local-model`;
    - main: `local-model-service.ts` (`LocalModelService`: the hardware check, the table's pick, Ollama, the setup and the provider in one place), `local-model-ipc.ts`, the preload's `window.insectoids.localModel`;
    - harness: ready providers carry `limits`, and OpenCode's config uses the real context length (output at most a quarter of it) and tool support instead of a fixed 128K;
    - renderer: `components/settings/LocalModel.tsx` (the offer and Settings → Local model), `lib/local-model-store.ts`, the offer on the wizard's "AI engines" step, a Local model section in Settings, and the managed provider marked in the Providers tab.
  - **Checks:** unit tests 1533 pass, 11 skipped; lint and typecheck are clean. e2e: 242 passed, 8 skipped, none failed (a clean full run), then the changed specs again after the last UI fixes (`local-model`, `first-run`, `first-run-full`, `providers-ui`, `accessibility`: 20/20). The screens were also looked at in screenshots.
  - **The offer** (setup and Settings): this computer in one line; the table's pick chosen, every other option that fits with maker, download size, licence, its reason, "untested" and "already downloaded"; models waiting for the 14-day rule; and, before the button, what setting up downloads: Ollama's version, size, licence and folder when it is missing, then the model's size and licence. Nothing downloads before "Set up". While it works: the step in words, a progress bar and Cancel. Afterwards: ready (with the numbers), too slow or failed (with the smaller model offered, naming its size and licence), or cancelled. When OpenCode is missing, the existing install dialog is offered (it shows the command and asks first).
  - **Setup:** the offer sits on the "AI engines" step; "Not now" moves on, downloads nothing, and leaves "Set up a free local model on this computer (optional)" open on the checklist (`CURRENT_PHASE` is now 5).
  - **Settings → Local model:** the model in use and its last check (words a second, graphics card share, context length, the copy the hive uses); Ollama's state with Stop/Start only for an Ollama the app started ("It's your own Ollama, so the app never stops it" otherwise); what is loaded now and its graphics card / RAM split; Check again; switch to another model (the one in use isn't offered again); and the models in Ollama, each removable after a confirmation that names its size (removing the one in use says local work stops, and removes its copy and provider).
  - **The provider:** a model that passes (ready or too slow) becomes `local-model` (preset Ollama, all three tiers on the app's copy, `limits` from the check, `managed`). The check counts as its test, so the hive may use it at once, and the engines are checked again. The provider form keeps `limits` and `managed` when it saves, and the Providers tab doesn't edit or remove it. It goes at the end of the user's providers: OpenCode uses the first ready one, so which work goes local is B1's to decide.
  - **Found and fixed on the way:**
    - A4 sent the fallback's download size as a fraction of a byte (6.6 × 1024³). The window rejected the whole update and showed a raw schema dump instead of "can't call tools". It now rounds, A4's tests validate every state against the shared contract, and the window never shows a schema dump.
    - The e2e fake Ollama ended its pull timer on the request's `close` event, which Node fires once the request body is read, so its pulls never finished.
  - **e2e** (`local-model.spec.ts`, with the full fake Ollama API in `e2e/support/fake-ollama-server.cjs`, which A3's fake release now also ships): the wizard flow from no Ollama to a ready, managed provider; "Not now"; the user's own Ollama with a model already there, set up, switch, remove with sizes; stop and start an Ollama the app started; a model without tools (explained, smaller one offered, nothing kept); axe on Settings → Local model and the remove dialog in both themes.
  - **Not done on this PC:** the new screens weren't run against the real Ollama here. OpenCode isn't installed on this PC (not on PATH, no global npm package), so the hive can't run work on the local model here yet; installing it is the "Install OpenCode…" button (npm, with consent).
- **B1 Which work goes local: done (2026-12-01).**
  - **The local model is its own engine** (`local`, "Local model"): OpenCode with only the managed `local-model` provider, free, with the model table's tier (`limits.tier` on the provider). Ordinary OpenCode now leaves that provider out and keeps the user's other providers. Before this, OpenCode ran on whichever ready provider came first, so the local model got either no work or all of OpenCode's.
  - **By tier** (`freeEngineFor`, router.ts): a light-tier model takes light work (low-priority first tries, the Scout, Ask the Brain); a standard-tier model (Flint 40B, Qwen3 Coder 30B, Devstral 24B) also takes first-try, normal-priority documentation and test cards (`LOCAL_STANDARD_ROLES`). Never the Queen or the Inspector, never a retry or a card the Foreman raised.
  - **Paid first for the rest** (`pickEngine`): everything the free engine may not take goes to a paid engine, even one the user listed after the local model. Only when no paid engine can run does the local model stand in, and the route says so ("fallback: no paid engine can run now, so the local model stands in"), so a computer with only a local model still works.
  - **Learning per model:** the Brain's learning numbers are now kept per engine × tier × model × effort (the model was already recorded per run; no schema change). The learner (`learnRoute`) counts only runs of the model that would run now, so switching models starts fresh, and it chooses among paid engines only. What goes local is decided by tier and by the local model's own record for that caste: with 5 or more finished runs and an expected pass rate under 80% ((passes + 1) / (runs + 2)), that work goes back to a paid engine on its own, and the route says why ("learned: Local model passed 2/7 tester cards, so they go to a paid engine").
  - **Checks:** unit tests 1542 pass, 11 skipped; lint and typecheck are clean. e2e: 240 passed, 8 skipped; the 2 failures were `engines.spec.ts` listing every engine without the new `local` one, which then passed 3/3 once updated. New tests: the router (by tier, the record, paid first, last resort), the learner per model, and the registry with a local adapter put first (by tier, the Queen, the Inspector and retries on the paid engine, learning moving work away after failures, a new model starting fresh, standing in when nothing else runs). The engine lists in the hive tests now include `local`.
  - **Real runs on this PC (2026-12-01, with the user's yes):**
    - **OpenCode 2.2.6** installed with npm (`npm install -g @opencode/cli@2.2.6`, MIT). npm 11.20 blocks install scripts by default, so OpenCode's own post-install step (a PowerShell copy) didn't run; it wasn't overridden. `opencode --version` and the hive's own detection both work without it.
    - **A real card on the local model** (the opt-in smoke test, `INSECTOIDS_SMOKE=1 OPENCODE_SMOKE_MODEL=insectoids-qwen3-8b OPENCODE_SMOKE_CONTEXT=16384`; the smoke test now passes the context length like the app does): OpenCode ran on the app's copy of Qwen3 8B at 16K context, used only the hive's tools, wrote `hello.txt` in the card's folder, the guard refused `.env` with nothing leaked, and the tokens were reported. Free, nothing left the PC. It ran OpenCode directly against Ollama, not through the app's hive and broker; that full path comes in the C1 demo.
    - **Flint 40B** (the table's pick here; 23 GB, Apache-2.0) pulled and checked: same build as checked in November (`9543f736310d`), 21.6 GB at 32K context, 41% on the graphics card, tools listed, tool call right.
    - **A second finding, fixed:** the first Flint check measured 70 words a second read (the check needs 60), against 415–468 measured directly. The first long prompt after a fresh load reads several times slower, and the one-word warm-up from A4 never read a long prompt. The warm-up now reads a long prompt of its own (different text, so Ollama's cache can't flatter the test). From cold again: **Flint 40B 47 words a second written, 511 read, 21 s load, 41% on the card; Qwen3 8B 57 written, 3,290 read, all on the card.** Both entries in the model table note this PC's numbers.
- **B2 Savings shown: done (2026-12-01).**
  - **What is measured against:** when the registry sends work to the local model, the route now names the paid route it replaced (`Route.insteadOf`: the engine and model the Treasurer would otherwise have picked, the same `pickEngine` choice among paid engines). The hive records it with the run. Brain schema **v17** adds `run_outcomes.instead_engine` and `instead_model` (null for every other run and for older runs).
  - **The price:** there is no fixed price table for paid models (the app already learns a model's price from its runs: Claude Code reports an API-equivalent cost even on a plan). `outcomes.pricePerToken(engine, model)` learns it from that model's own runs with a cost (reported costs first, else the hive's estimates; never local runs). With no price yet, a local run counts in tokens only.
  - **The arithmetic** (`packages/harness/src/local/savings.ts`, plain code): each local run's tokens × its paid route's price per token, summed in total, per local day and per goal, with the routes it is measured against; `savingsLine` says it in one sentence, always "(estimate)".
  - **Budgets → "Saved by your local model"** (last 14 days; hidden until the local model has done work): the line; local runs, tokens and "Saved (estimate)"; by day; by goal; and a note naming the paid routes and saying why it's an estimate (a paid model wouldn't have used exactly the same tokens).
  - **The digest** gets one line for its period (e.g. "Your local model did 4 runs, about 200K tokens; on the paid route they'd have cost about $0.60 (estimate)."). It doesn't make the digest "unseen" by itself.
  - **Checks:** unit tests 1554 pass, 11 skipped; lint and typecheck are clean. e2e: 244 passed, 8 skipped (a clean full run). New tests: the arithmetic (pricing, per day and goal, unpriced runs, one price lookup per route, the wording), the Brain's queries and the v17 migration, the registry naming the replaced route (and none for paid routes or with no paid engine ready), and the digest line for its period. The v15/v16 migration tests now also drop v17's columns when they build older Brains.
  - **e2e** (`local-savings.spec.ts`): a goal runs on the scripted engine; an e2e-only hook (`seedLocalRuns`, refused outside e2e) then records local runs for it the way the hive records them, plus one paid run that prices the route, because under e2e no card can run on a real local model. Budgets shows the line, runs, tokens, "about $0.60", by day, by goal and the note (axe passes on the section); the digest shows the same line. The digest's "overnight" test failed in a run with other specs and 3 times when repeated in parallel, then passed 3/3 one at a time: a load-sensitive test (it also failed in A3's full run), not B2.
- **C1 Phase 5 demo: done (2026-12-01); the second real run passed all three parts.**
  - **The runner:** `apps/desktop/e2e/phase5-demo.spec.ts` (`INSECTOIDS_DEMO5=real|fake`), like the earlier demos, into `demo-runs/<time>-phase5[-fake]/`. Real: a throwaway profile and a throwaway copy of tiny-text, this computer's hardware (the new `INSECTOIDS_E2E_REAL_HARDWARE=1`) and its own Ollama on 127.0.0.1:11434 (used as it is, never stopped), Claude Code and the local model. Fake: the scripted engine, a fake Ollama, and the e2e hook standing in for local runs. The dry run passed (6 s).
  - **First real run** (13:34 UTC, with the user's yes after an estimate of 80–150K Claude Code tokens, about $0.55–0.90 at API prices, on the Max plan):
    - **Part 1 passed:** the setup offer read the RTX 4080 (12 GB), 32 GB RAM and 731 GB free, found Ollama 0.40.19, picked Flint 40B (already downloaded, so only checked: 47.6 words a second written, 510 read, 41% on the card, tool call right) and made it the `local-model` provider (tier standard, 32K context).
    - **Part 2 routed as designed:** the Queen (Opus), the coder card (Sonnet, normal priority) and its Inspector ran on Claude Code ($0.49 together); the low-priority README card went to the local model ("rule: light work goes to the free model on this computer (Local model)"), measured against Claude haiku. Flint did the card well (it reported a 10-line section, nothing else touched), but took 6¼ minutes and read 350,000 tokens (OpenCode sends the conversation again on every step) to write 11,000.
    - **Then it stopped:** those free tokens counted against the goal's 400,000-token budget, the goal hit it, the hive asked about the budget, and the README card's Inspector run was stopped before it judged. The hive counted that stopped check as a failed attempt, wrote a "lesson" saying so, and marked the local run as failed (which B1's learning would hold against the model).
  - **Fixed:**
    - **The goal's token budget counts paid tokens only** (the user's decision, 2026-12-01): a route to a free engine is marked `free`, and a free run is recorded in full (routing, Budgets, savings) but adds nothing to the goal's spent tokens and isn't held to its card's share of the budget. Its own turn and time limits still bound it.
    - **A stopped Inspector run gives no verdict:** the card stays in review and is inspected again on the next pass; no attempt is used, no lesson is written, and the insect's runs aren't settled as failed (as with an engine limit). This was there before Phase 5.
    - The demo now writes every run's route into `summary.json` even when it stops early.
  - **Checks after the fixes:** unit tests 1556 pass, 11 skipped (two new hive tests reproduce both findings and pass now); lint and typecheck are clean. e2e: 244 passed, 9 skipped (a clean full run; the demo is skipped in normal runs).
  - **Second real run: passed** (15:18 UTC, 12.1 minutes, with the user's yes; `demo-runs/2026-12-01T15-17-57-162Z-phase5/`):
    1. The offer picked and checked Flint 40B again and made it the provider.
    2. The goal's two cards split as designed: the README card on the local model ("rule: light work goes to the free model on this computer (Local model); low priority card"; 436K tokens read and written, free) passed its Inspector; the Queen (Opus, $0.17), the coder card (Sonnet, $0.24) and both Inspector checks (Sonnet, $0.09 and $0.06) ran on Claude Code, about $0.56 at API prices on the Max plan. The merge was approved, the change is on main, and the sample's tests pass (6/6).
    3. Budgets and the digest showed the saving: "Your local model did 1 run, about 436K tokens; there's no price for the paid route yet, so the saving is in tokens only."
  - **Found in the second run:** the saving couldn't be priced.
    - **A bug, fixed:** the replaced route names the model as Claude Code is asked for it ("haiku"), while runs record the reported name ("claude-haiku-5-5"), so the price lookup never matched. `pricePerToken` now also finds a short name as a whole part of a reported one ("son" doesn't match "sonnet"; another engine's runs never count).
    - **Decided by the user (2026-12-01): tokens only, no price list.** The route the local model replaces is the light tier, and once a local model takes light work, the light paid model rarely runs, so its price is rarely learned (in this demo no haiku run happened at all). The saving stays in tokens until a price is learned from the paid model's own runs; the app ships no price list. On a plan, tokens (plan usage) are the closer measure anyway.
- **C2 Release v0.0.5: in progress (2026-12-01).** The version is 0.0.5; README (status, what works, the Phase 5 demo and its command, roadmap), CONTRIBUTING and the build roadmap are updated, with a screenshot from the passing demo (`design/screenshots/phase-5-demo-local-model-ready.png`). The branch was pushed to GitHub with the user's yes (2026-12-01). Next: CI on Windows, macOS and Linux, then merge into `main` and tag `v0.0.5` (the release workflow builds a draft), and the user checks and publishes the draft.
  - **Added to v0.0.5 (2026-12-08, the user's request): any folder as a project.** Work someone had started (uncommitted, in setup only) was finished and reworked: main checks the picked folder with git; a folder that isn't a repository (or has no first commit) gets an offer that says what the first commit holds and what stays out (dependency and build folders, secret-looking files by name and by the app's secret guard), and refuses the home folder, a drive root, and folders over 20,000 files or 2 GB. On yes: `git init` on `main`, the left-out list in `.git/info/exclude` (no file of the user's changes), a first commit by the user's git name or the hive's, empty if the folder is. The window can only accept the folder it was just offered; dismissing withdraws it, and an offer expires after 10 minutes. In setup and on the Queen screen. Tests: 10 unit tests against real git (with the computer's own git settings kept out), 3 e2e tests (setup, the Queen screen with "Not this folder" and an empty folder, a repository opening as before; axe on the offer). The e2e test caught that "Not this folder" didn't withdraw the offer in main; fixed.
