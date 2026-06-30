# agents.md — Building Bitburner Scripts in This Repo

This file orients an AI agent (or a new contributor) to writing **Bitburner** automation scripts
in this repository. Read it before writing any script. It tells you how the toolchain works, where
the authoritative game API lives, the conventions to follow, and where to find deep documentation
on each game system.

> **What this repo is:** TypeScript source for Bitburner scripts. You author `.ts` in `src/`; a
> build watcher compiles to `.js` in `out/`; a filesync server pushes those `.js` files into the
> running game over the Remote API. The game's full API is mirrored into
> `NetScriptDefinitions.d.ts` at the repo root for IntelliSense and type-checking.

---

## 0. On-demand documentation rule (READ THIS)

Game-system documentation lives in [`docs/game-architecture/`](docs/game-architecture/). The
**core** systems are documented; **advanced** systems are tracked as stubs (⬜) in
[`docs/game-architecture/README.md`](docs/game-architecture/README.md).

**Before writing a script that automates a game system, check the coverage table.**

- If the system's row is **✅**, read that doc, then build.
- If the system's row is **⬜ (not yet documented)**, **stop and ask the user**:
  > "There's no architecture doc for *<system>* yet. Want me to research the source and generate
  > `docs/game-architecture/<system>.md` first? It'll make the script more accurate."
  - If **yes**: research it from the `c:\git\bitburner` source + in-game docs, write
    `docs/game-architecture/<system>.md` in the same shape as the existing docs (mechanics → NS
    API → patterns → source-of-truth), then **flip that row to ✅** (replace `_not yet_` with the
    link) in `docs/game-architecture/README.md`, then build the script.
  - If **no**: proceed using `NetScriptDefinitions.d.ts` and the source directly, but tell the
    user the script is less validated.

This keeps documentation growing exactly as the user's scripting needs expand, and prevents asking
twice for the same system.

---

## 1. Authoritative sources (trust in this order)

Bitburner mechanics are specific and easy to get subtly wrong. **Never guess a signature, RAM
cost, or formula — look it up.** Sources, ranked:

1. **`NetScriptDefinitions.d.ts`** (repo root) — auto-synced from the *running game*. This is the
   real, current API surface: every `ns` function, its parameters, and its return type for **this
   build**. When in doubt about a call, grep this file.
2. **`c:\git\bitburner` source** — the game's implementation: formulas, constants, mechanics.
   Especially:
   - `src/Netscript/RamCostGenerator.ts` — every function's RAM cost.
   - `src/Hacking.ts`, `src/Server/` — hacking/server formulas and constants.
   - `src/Documentation/doc/en/` — the in-game manual (`basic/`, `advanced/`, `programming/`).
   - `markdown/bitburner.*.md` — generated per-function API reference.
   > ⚠️ This source tree can **drift** from the synced game (it's a dev checkout, and is a
   > customized/fork build). If the `.d.ts` and the source disagree on a call's *shape*, the
   > `.d.ts` wins. Use the source for *mechanics*, the `.d.ts` for *signatures*.
3. **[`docs/game-architecture/`](docs/game-architecture/)** — curated summaries written from the
   above. Start here for orientation; verify specifics against 1 and 2.

When you need current third-party API docs, the official reference is also published, but the
local `.d.ts` is the ground truth for this game instance.

---

## 2. Dev workflow (how code reaches the game)

Setup is described in [`README.md`](README.md). In short:

1. **`startBuildWatcher.cmd`** — runs `tsc` in watch mode: `src/**/*.ts` → `out/**/*.js`. (First
   run errors about missing `NetScriptDefinitions.d.ts` until the game connects — that's normal.)
2. **`startFileSync.cmd`** — runs the Remote API filesync on port **12525** (see
   `filesync.json`). It pushes `out/*.js` into the game and pulls the live
   `NetScriptDefinitions.d.ts` back into the repo root.
3. In-game: **Options → Remote API**, enter the port, **Connect**. Status goes Online, definitions
   sync, scripts deploy.

Implications for you as an agent:
- **You write `.ts` in `src/`. Only compiled `.js` from `out/` runs in-game.** Don't hand-edit
  `out/`.
- Build/type errors surface in the build-watcher terminal — a script with TS errors won't deploy.
- `NetScriptDefinitions.d.ts` is **git-ignored and auto-generated** — never edit it by hand; treat
  it as read-only truth.
- `filesync.json` only syncs `.js`; `tsconfig.json` outputs to `out/` with `baseUrl: src/`.

---

## 3. Import conventions (must satisfy both `tsc` and the game)

From `README.md` and the existing code:

- **No file extensions** on import paths.
- **Reference the definitions by relative path** to where your script sits, e.g. from
  `src/shared/foo.ts`: `import { NS } from "../../NetScriptDefinitions";`. From a script directly
  in `src/`: `import { NS } from "../NetScriptDefinitions";`.
- **Reference other repo scripts by full path from `src/`** (the `baseUrl`), e.g.
  `import { ILogger } from "shared/logger";`.
- Every runnable script exports `export async function main(ns: NS): Promise<void>`.

Minimal script skeleton:

```ts
import { NS } from "../NetScriptDefinitions";

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");
  const opts = ns.flags([["target", "n00dles"]]);
  ns.tprint(`Hello from ${ns.getHostname()}, target=${opts.target}`);
}
```

---

## 4. Script authoring conventions

These come straight from the execution model — full detail in
[`docs/game-architecture/scripting-model.md`](docs/game-architecture/scripting-model.md).

- **Mind RAM.** Every script costs ≥ 1.6 GB plus the cost of every `ns.*` function it *references*
  (static analysis — referencing pulls in the cost even without calling). Keep per-thread workers
  tiny; put expensive functions (`exec`, `getServer`, singularity, stock) in a single scheduler on
  `home`. Check cost with `ns.getScriptRam(file)` or the terminal `mem` command.
- **Prefer free (0 GB) functions:** `print`, `tprint`, `sleep`, `read`/`write`/`peek` (ports &
  files), `flags`, `disableLog`, `atExit`, the entire `ns.ui.*` and `ns.formulas.*` namespaces.
- **Never block the game.** Any long `while` loop must `await` (`ns.sleep`, or the
  hack/grow/weaken promises). An `await`-less infinite loop freezes Bitburner; the editor flags it
  — suppress only with `// @ignore-infinite` when truly intentional.
- **Use `ns.flags` for options** (it's 0 GB and gives `--help`); positional values are on
  `ns.args`.
- **Threads multiply effects.** `ns.run(file, threads, ...args)` /
  `ns.exec(file, host, threads, ...args)` return a PID (0 = failed, usually out of RAM).
- **`exec` to remote hosts needs the file there** — `ns.scp(file, host)` first.
- **Cross-script state** goes through numbered **ports** (`writePort`/`readPort`/`getPortHandle`)
  or files — see the shared libraries below rather than rolling your own.

---

## 5. Shared libraries in this repo (`src/shared/`)

Reuse these instead of reinventing. (Signatures verified from source.)

| Library | Exports | Use it for |
| --- | --- | --- |
| `shared/PortType.ts` | `enum PortType { GLOBAL_LOGGER=1, CONTROLLER=2, CONTROLLER_MUTEX=3 }` | Central registry of which port number does what — add new ports here to avoid collisions. |
| `shared/logger.ts` | `LogLevel`, `ILogger`, `Logger`, `NullLogger` | Leveled logging (`ERROR`→`DEBUG`, plus `GLOBAL`). Pass loggers around as **`ILogger`** so they're swappable. `Logger(ns, level, logToTerminal)`. |
| `shared/remoteLogger.ts` | `RemoteLogger` (+ receiver) | Write logs to a shared port so many scripts funnel output into one window. Run `remoteLoggerReceiver.js` to drain it. Good for tracking "what spent my money". |
| `shared/MutexLock.ts` | `MutexLock` | Mutual exclusion across scripts (e.g. guarding a shared port). |
| `shared/controller/ExecutionController.ts` | `ExecutionController`, `OperationType` | Feature flags over a port — toggle behavior in running scripts (e.g. pause hacknet buying) without killing them. `run shared/controller/ExecutionController.js` prompts to set/clear a flag. |
| `shared/scriptRunner.ts` | `ScriptRunner` | Launch a script and optionally **block until it finishes** (`runAndWait`). Does its own RAM check; `run` returns `-1` if RAM is insufficient. |

`src/allExamples.ts` is a worked example wiring several of these together. `tsconfig.json` strict
mode is on — keep types clean.

---

## 6. Game-system documentation index

Deep docs live in [`docs/game-architecture/`](docs/game-architecture/). Read the relevant one
before scripting that system; obey the **on-demand rule** (§0) for any ⬜ system.

**Foundational (read first):**
- [overview.md](docs/game-architecture/overview.md) — progression spine, resets, BitNodes/
  Source-Files, where money comes from.
- [scripting-model.md](docs/game-architecture/scripting-model.md) — RAM, threads, async,
  ports, args/flags, `run`/`exec`/`spawn`. **The execution model.**

**Core systems (✅ documented):**
- [hacking.md](docs/game-architecture/hacking.md) — `hack`/`grow`/`weaken`, security, money/XP
  formulas, the HGW/HWGW loop. *The main money engine.*
- [servers-and-network.md](docs/game-architecture/servers-and-network.md) — network crawl,
  rooting (nuke + port openers), server properties, purchased servers, deploying workers.
- [factions-augmentations.md](docs/game-architecture/factions-augmentations.md) — reputation/
  favor, buying & installing augs, the soft reset, Singularity calls.
- [hacknet.md](docs/game-architecture/hacknet.md) — nodes vs servers, upgrade ROI loop, hashes.
- [stock-market.md](docs/game-architecture/stock-market.md) — TIX/4S access, positions,
  forecast-driven trading.
- [coding-contracts.md](docs/game-architecture/coding-contracts.md) — finding/solving `.cct`
  contracts, the `ns.codingcontract` API, all ~30 types.
- [crimes.md](docs/game-architecture/crimes.md) — success formula, the EV/training math,
  `ns.singularity` crime info.
- [darknet.md](docs/game-architecture/darknet.md) — fork-specific `ns.dnet.*`: sessions,
  cracking, caches, stasis links, migration.

**Advanced systems (⬜ — ask before scripting; see the tracker):**
Singularity · company/faction work · programs & darkweb · sleeves · grafting · gangs ·
corporations · bladeburner · Stanek's Gift · IPvGO · infiltration · BitNodes/Source-Files
(detailed) · intelligence · Formulas API. Full status in
[docs/game-architecture/README.md](docs/game-architecture/README.md).

---

## 7. Quick checklist for writing a new script

1. Identify the game system(s) involved → check the coverage table (§0). Generate the doc if ⬜.
2. Look up exact signatures/RAM in `NetScriptDefinitions.d.ts`; mechanics in the architecture doc
   and `c:\git\bitburner` source.
3. Write `.ts` in `src/` with `export async function main(ns)`, correct imports (§3).
4. Keep per-thread RAM minimal; `await` in loops; use `ns.flags` for options; reuse shared libs.
5. Let the build watcher compile and filesync deploy. Resolve any TS errors shown in the watcher.
6. Run it in-game (`run yourscript.js`), check output via `tail`/the logger.
