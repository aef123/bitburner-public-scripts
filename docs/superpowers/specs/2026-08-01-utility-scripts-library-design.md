# Utility Scripts Library — design

**Date:** 2026-08-01
**Status:** approved

## Goal

Turn `bitburner-public-scripts` into a clean, shareable library of general-purpose Bitburner
tooling. The personal, playstyle-specific scripts are already gone. What remains needs three
things: the missing pieces pulled forward from `c:\git\bitburner-scripts`, BitWire added with a
working sample app, and documentation that makes any of it usable by someone who didn't write it.

## Non-goals

- Modifying `c:\git\bitburner-scripts` or `c:\git\bitwire-vscode`. Both are read-only sources.
- Publishing the SDK to npm. It is consumed locally via a `file:` dependency.
- Building a relay, a multiplexer, or anything else BitWire's upstream design explicitly defers.
- Porting the `bitwire-vscode` extension. It is a *consumer* of the API, not the API.

## What comes across

### From `bitburner-scripts/src`

| Source | Destination | Notes |
|---|---|---|
| `factions.ts` | `src/factions.ts` | Sole dependency is `ui/lib/dom.ts`, already byte-identical here |
| `metric-scraper.ts` | `src/metric-scraper.ts` | Stock-build game metrics; depends on `serverWalker`, already here |
| `shared/otlpClient.ts` | `src/shared/otlpClient.ts` | New file |
| `shared/otlpLogger.ts` | `src/shared/otlpLogger.ts` | **Replaces** the existing file |
| `remoteApi/**` | `src/remoteApi/**` | BitWire game side, ~3.6k lines across 9 files |

### From `bitburner-scripts/sdk`

`sdk/` comes across whole — `src/`, `test/`, `scripts/copy-types.mjs`, `package.json`,
`tsconfig.json`, `tsconfig.test.json`, `vitest.config.ts`, `README.md`. `node_modules/` and
`dist/` are excluded; both are already covered by `.gitignore`.

### The otlpLogger swap is an upgrade, not a sidegrade

The version currently in this repo does `import { NS, NSTelemetry } from "../../NetScriptDefinitions"`.
That only compiles against a forked game's definitions. The moment anyone follows this repo's own
setup instructions and lets filesync pull stock definitions down from an unmodified game, the
import fails and every script that logs stops building.

The replacement declares the `NSTelemetry` shape locally and feature-detects `ns.telemetry` once at
construction:

- **Engine build** (fork exposing `ns.telemetry`): logs, metrics, and traces ride the game's own
  pipeline at 0 GB. No scraper needed — the engine auto-captures.
- **Stock build**: falls back to `OtlpClient`, which formats OTLP/JSON and POSTs to a collector
  using the page realm's global `fetch`. Also 0 GB, because a bare `fetch` reference costs no RAM
  and the file never names `window` or `document`. Pair it with `metric-scraper.js` for game-wide
  metrics.

Both backends expose an identical surface, so caller scripts never learn which build they're on.

## Fidelity rule

**Copied files stay byte-identical to upstream** unless a change is required for the file to work
in this repo. Re-syncing later should be a plain `diff`, not a merge. The complete list of
permitted edits:

1. `sdk/package.json` — drop the `generate` and `check:generated` scripts. They invoke
   `../tools/gen-sdk.mjs`, which is not coming across. Add `fix-esm-extensions.mjs` to `build`.
   Everything else, including the `ws` dependency, is unchanged.
2. `sdk/README.md` — repoint links that referenced upstream design specs at the docs written here,
   and replace the regeneration section (there is no generator here) with how to refresh the
   generated files by copying, plus the `game.call()` escape hatch for fork-only namespaces.
3. `sdk/scripts/fix-esm-extensions.mjs` — **new file, added during implementation.** See below.

Nothing else is touched. `sdk/src/`, `sdk/test/`, and every file under `src/` are byte-identical.

### The one unplanned addition

The SDK as copied **could not be loaded by Node at all**. It declares `"type": "module"` but
compiles with `"moduleResolution": "Bundler"`, which permits extensionless relative specifiers and
emits them verbatim. Node's ESM resolver does not do extension search, so the first real `import`
of `dist/index.js` throws `ERR_MODULE_NOT_FOUND`. The emitted `.d.ts` files carry the same
specifiers, so a consumer on `moduleResolution: NodeNext` also silently loses every type and sees
only implicit-`any` errors in its own code.

This survived upstream because the test suite runs under Vitest, which resolves like a bundler, and
the single consumer example is typechecked but never executed — its own header says so. Nothing in
that loop ever asks Node to load `dist/`. The sample app built here is the first thing that does.

The post-build rewrite was chosen over the more correct fix (`moduleResolution: NodeNext` plus a
`.js` suffix on every relative import across `src/`) specifically to preserve the fidelity rule.
If that rule is ever dropped, take the correct fix instead.

Where an upstream file's header comment names tooling that lives only
upstream (`tools/gen-paths.mjs --check`, the `NetscriptDefinitions.snapshot.d.ts` diff), the
comment stays as written and `docs/bitwire-game-api.md` explains that the generator lives in the
private repo.

## Sample app — `examples/bitwire-dashboard`

A Node + TypeScript program depending on the local SDK via
`"bitburner-bitwire-client": "file:../../sdk"`.

The point of the app is the inversion: **the game dials you**. Browsers can't listen on a port, so
the in-game script is the WebSocket client and this app is the server. Everything the app does is
sequenced to teach that.

Flow:

1. Token from `BB_TOKEN` or `--token`. Never hardcoded, never printed. It is the shared secret;
   only an HMAC of the app's nonce crosses the wire.
2. `BitWire.listen({ port: 12526, token })` — reports that it is listening and waiting.
3. `waitForGame()` — prints the negotiated protocol version, the game's `impl` string, and the
   published limits.
4. **One-shot calls.** Player, `getServer("home")`, owned augmentations. Demonstrates that
   `await game.ns.*` is ordinary typed TypeScript with real overloads.
5. **Subscription.** `game.every(1000, { … }, { dedupe: true })` driving a terminal dashboard
   repainted in place: money, hacking skill, home RAM, running scripts. Reads `dash.intervalMs`
   for the effective interval, since a request below the server's `minIntervalMs` is clamped
   rather than rejected. Handles per-entry `t.errors` (ticks are fault-isolated) and reports
   `t.gap`.
6. **SIGINT** — dispose the subscription, `close()` the listener, exit 0.

Disconnect and reconnect are handled. The game restarting is the first thing anyone hits, and the
absence of a `connect()` on this side is the API's most surprising property.

## Documentation

`docs/` gets an index plus eleven pages.

**Libraries** — one page per coherent subsystem, not per file:

| Page | Covers |
|---|---|
| `logging.md` | `shared/logger.ts` (ILogger, LogLevel, the metrics/traces interfaces), `shared/remoteLogger.ts`, `remoteLoggerReceiver.ts` |
| `otel.md` | `shared/otlpClient.ts`, `shared/otlpLogger.ts`, `metric-scraper.ts`; engine vs. stock backends; collector setup and the CORS requirement |
| `coordination.md` | `shared/PortType.ts`, `shared/MutexLock.ts`, `shared/controller/ExecutionController.ts`, `shared/scriptRunner.ts` |
| `servers-and-batching.md` | `shared/serverWalker.ts`, `shared/batchMath.ts` |
| `ui-toolkit.md` | `ui/lib/dom.ts`, `ui/lib/nav.ts`, `ui/palette.ts`, `ui/reset.ts` — including the 25 GB `eval` dodge and the never-`ns.sleep`-in-a-UI-script rule |
| `bitwire-game-api.md` | `src/remoteApi/` — protocol, token/HMAC handshake, the RAM ratchet, blocking vs. unbounded paths, the five sentinels, error codes. Adapted from upstream's reference doc and made self-contained |
| `bitwire-sdk.md` | The `sdk/` package — `listen`, `waitForGame`, `game.ns`, `every`, `detached`, `LogTail`; building and linking it |

**Scripts** — every runnable script is documented, grouped by theme rather than split one file per
script. Four pages: `scripts-hacking.md`, `scripts-progression.md`, `scripts-gang.md`,
`scripts-ui.md`. Each script gets a section: what it does, how to run it, flags, dependencies.

Twenty-eight single-script stub pages would rot within a month of play. Four themed pages that
someone actually re-reads will not. The arcade keeps its existing `src/arcade/README.md`; the
index links to it rather than duplicating it.

## README

Rewritten to: what this repo is → setup (build watcher, filesync, Remote API port) → a table of
every library and every script with links into `docs/` → a BitWire section explaining the two
halves → an examples section pointing at `examples/bitwire-dashboard`.

## Verification

- `npx tsc -p tsconfig.json` builds `src/` clean, including the new `remoteApi/` tree.
- `mem remoteApi/remote-api.js` in-game reports exactly 8.00 GB. This is a **manual** gate and
  cannot be automated here: it proves `ns.ramOverride(8)` is still the literal first statement of a
  `function main` declaration. If a build setting ever rewrites that declaration into a variable,
  nothing fails at build time — it fails at runtime, uncatchably, on the first expensive dispatch.
- `npm --prefix sdk run build` succeeds and `npm --prefix sdk test` passes.
- The sample app typechecks against the built `sdk/dist`.
- Every relative link in `docs/` and `README.md` resolves.
- `git status` in both source repos is unchanged from the session start.
