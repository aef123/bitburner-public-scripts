# Scripting Model: RAM, Threads, Async, Ports, Args

This is the execution model every Bitburner script lives inside. Get this right and the
mechanic-specific docs become straightforward.

## The `main` entry point

Every runnable script exports an async `main(ns)`:

```ts
import { NS } from "../NetScriptDefinitions";

export async function main(ns: NS): Promise<void> {
  // your logic
}
```

- `ns` is the NetScript API object — your only handle to the game. You cannot import game state
  any other way.
- In this repo you write **TypeScript** in `src/`; the build compiles to `.js` in `out/`, and
  filesync pushes the `.js` into the game. See [`../../agents.md`](../../agents.md).

## RAM is the core constraint

Every script costs RAM to run, and that RAM is what limits how many threads (and therefore how
much hacking throughput) you get.

- **Base cost: 1.6 GB** per script, just to exist.
- **Each `ns` function you reference adds its cost** — whether or not you call it. The cost is
  **static**: the RAM checker scans your code for `ns.*` usage. Importing a helper that touches
  expensive functions pulls their cost in too.
- Cost is **per running instance**, and multiplies by thread count: a 2.4 GB script at 100
  threads needs 240 GB.

Representative costs (from `src/Netscript/RamCostGenerator.ts`):

| Function | RAM (GB) |
| --- | --- |
| script base | 1.60 |
| `ns.hack` / `ns.grow` / `ns.weaken` | 0.10 / 0.15 / 0.15 |
| `ns.scan` | 0.20 |
| `ns.nuke`, `ns.brutessh`, … (port openers) | 0.05 each |
| `ns.exec` | 1.30 |
| `ns.run` | 1.00 |
| `ns.spawn` | 2.00 |
| `ns.scp` | 0.60 |
| `ns.getServer` | 2.00 |
| `ns.getServerMaxRam` / `getServerUsedRam` | 0.05 |
| `ns.getServerMoneyAvailable`, `getServerSecurityLevel`, … (`getServer*` family) | 0.10 |
| Singularity functions | 2–5 (×16/×4 without SF-4) |
| `ns.stock.getPrice` / `buyStock` | 2.0 / 2.5 |

**Free functions (0 GB):** `ns.print`, `ns.tprint`, `ns.sleep`, `ns.read`, `ns.write`,
`ns.peek`, `ns.clearPort`, `ns.flags`, `ns.disableLog`, `ns.getScriptName`, `ns.atExit`, the
whole `ns.ui.*` namespace, and the entire `ns.formulas.*` API. Lean on these heavily.

**RAM-minimizing tactics:**
- Keep the per-thread worker tiny. The classic pattern is three single-purpose scripts —
  `hack.js`, `grow.js`, `weaken.js` — each only referencing its one verb, so each costs
  `1.6 + 0.1/0.15`. A scheduler with the expensive functions runs once on `home`.
- Check a script's cost with `ns.getScriptRam(file, host)` or the terminal `mem` command.
- `ns.ramOverride()` and `RunOptions.ramOverride` can lower static cost when you *know* a
  statically-present function won't be called — the dynamic checker still enforces actual calls.

## Threads

A script launched with N threads runs **one** JS execution, but `ns.hack`/`grow`/`weaken` have
their effect multiplied by N. 5 threads of a hack that steals \$10k steals \$50k.

```ts
ns.run("hack.js", 100, "n00dles");        // 100 threads
ns.exec("grow.js", "home", 50, "n00dles"); // 50 threads on a specific host
```

`ns.run`/`ns.exec` return a **PID** (0 on failure — usually not enough RAM). Thread count is
capped by `floor(freeRam / scriptRamPerThread)`.

## Async & the never-ending loop

Scripts are cooperative. A `while (true)` loop with no `await` will **freeze the game**, because
JS is single-threaded and nothing else can run.

- Always `await` inside long loops: `await ns.hack()`, `await ns.sleep(ms)`, etc.
- `ns.hack/grow/weaken` are async and resolve when the action completes (seconds to minutes).
- The editor flags an `await`-less infinite loop; suppress only with `// @ignore-infinite` when
  intentional (e.g. a tight scheduler that you know yields elsewhere).

## Identifying scripts & processes

- A script is identified by **PID**, or by **filename + host + exact args** (order and type must
  match — `"5"` ≠ `5`).
- `ns.ps(host)` lists processes; `ns.isRunning(pid)` / `ns.getRunningScript()` inspect them.
- `ns.kill(pid)` / `ns.kill(file, host, ...args)` / `ns.killall(host)` stop scripts.

## Arguments & flags

- Positional args come in on `ns.args` (typed `(string|number|boolean)[]`).
- For named options use `ns.flags(...)`, which also wires up `--help`:

```ts
const opts = ns.flags([
  ["target", "n00dles"],
  ["threads", 1],
  ["loop", false],
]);
const target = opts.target as string;
```

- `ns.flags` is **0 GB** — use it freely. Leftover positional args land in `opts._`.

## Ports & cross-script communication

Scripts on different servers share state through **ports** (numbered in-memory queues) and the
filesystem.

- `ns.writePort(n, data)` / `ns.readPort(n)` / `ns.peek(n)` / `ns.clearPort(n)` — all **0 GB**.
- `ns.getPortHandle(n)` returns a handle with `.full()`, `.empty()`, `.nextWrite()` for
  backpressure and blocking.
- Files: `ns.write(file, data, mode)` and `ns.read(file)` (also 0 GB) for larger/persistent data.
- This repo wraps ports in helpers: see `src/shared/PortType.ts` (port assignments),
  `remoteLogger.ts` (centralized logging over a port), `MutexLock.ts`, and
  `ExecutionController.ts` (feature flags over a port). Prefer these over raw port juggling.

## Launching more scripts

| Function | RAM | Behavior |
| --- | --- | --- |
| `ns.run(file, threadsOrOpts, ...args)` | 1.0 | Run on the **current** host |
| `ns.exec(file, host, threadsOrOpts, ...args)` | 1.3 | Run on **any** host you have root on (file must exist there — `ns.scp` it first) |
| `ns.spawn(file, threadsOrOpts, ...args)` | 2.0 | Kills the current script, then runs `file` after a delay |

`RunOptions` (the object form of the thread arg) supports `{ threads, temporary, ramOverride,
preventDuplicates }`.

## Source of truth

- `src/Netscript/RamCostGenerator.ts` — every RAM cost.
- `src/Script/RamCalculations.ts` — how static RAM is computed from your code.
- `NetScriptDefinitions.d.ts` (repo root) — exact signatures of `run`/`exec`/`flags`/`RunOptions`.
- In-game doc: `src/Documentation/doc/en/basic/scripts.md` and `ram.md`.
