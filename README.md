# Bitburner Utility Scripts

General-purpose tooling for [Bitburner](https://github.com/bitburner-official/bitburner-src),
written in TypeScript with full intellisense, automatic build, and automatic push into the game.

Nothing here is tied to a particular play style. The repository contains three things:

- **[BitWire](docs/bitwire-game-api.md)**: a user-space Remote API that exposes the entire `ns`
  API over JSON-RPC, so you can drive your game from Node, Python, or an editor extension. No game
  modifications. Ships with a typed client and a
  [working sample app](examples/bitwire-dashboard).
- **Libraries you import**: logging, OpenTelemetry at zero script RAM, port coordination, network
  walking, and a toolkit for mounting real React windows into the running game.
- **Scripts you run**: three in-game windows, a contract solver, a metrics exporter, and Zork.

Everything works on a **stock game**. Scripts that need Source-File 4 (Singularity) are marked SF-4
in the tables below.

Full documentation: **[docs/](docs/README.md)**

---

## Setup

**Prerequisites:** Node 18+, and Bitburner. Type checking against `NetScriptDefinitions.d.ts`
requires an editor with TypeScript language-server support, such as VS Code.

```bash
npm install
```

Then run two long-lived processes, each in its own terminal:

| | Cross-platform | Windows shortcut |
|---|---|---|
| Compile `src/` → `out/` on every save | `npm run watch` | `startBuildWatcher.cmd` |
| Push `out/` into the running game | `npm run sync` | `startFileSync.cmd` |

Finally, in Bitburner go to **Options → Remote API**, enter **12525**, and select Connect.

On success:

- Remote API Status goes to **Online**
- `src/` compiles to `out/`
- `out/` is pushed into the game
- `NetScriptDefinitions.d.ts` in the repo root is refreshed from your build

You can now `run` any of the scripts below.

Configuration lives in [`filesync.json`](filesync.json): the port, the `out/` folder it watches,
and `allowedFiletypes: [".js"]`. That last field is load-bearing. It means a `.txt` in the game is
never pulled back into the repo, so BitWire's token file cannot leak into your git history.

> **Filesync and BitWire use different ports.** Filesync owns **12525**. BitWire uses **12526**.
> Sharing one port makes the two contend for the same connection.

> **The committed `NetScriptDefinitions.d.ts` is from a forked build**, so it declares a few things
> stock Bitburner doesn't. Filesync overwrites it with whatever your game exposes, and nothing here
> breaks either way, because no script imports a fork-only type. (`shared/otlpLogger.ts` declares
> the one it needs locally and feature-detects at runtime, precisely so that this stays true.)

### Import rules

For imports to work in both TypeScript at build time and Bitburner at runtime:

- **No file extensions** on import lines.
- Reference `NetScriptDefinitions` by path **relative to the importing script**
  (`../../NetScriptDefinitions.d.ts`).
- Reference everything else by **full path from `src/`** (`shared/logger`, `ui/lib/dom`).

---

## Scripts

### In-game windows

| Script | | |
|---|---|---|
| `ui/palette.js` | Ctrl+K fuzzy page-jump palette | [docs](docs/scripts-ui.md) |
| `factions.js` | Every faction, its requirements, your live progress, a Join button | SF-4 · [docs](docs/scripts-ui.md) |
| `ui/augs.js` | Augmentation marketplace, sorted by what you can actually get | SF-4 · [docs](docs/scripts-ui.md) |

Real React components mounted into the game's own DOM, styled from your current theme. Kill the
script to close the window.

### Everything else

| Script | | |
|---|---|---|
| `solve-contracts.js` | Solves every coding contract on the network. Skips unknown types rather than wasting tries. | [docs](docs/scripts.md) |
| `metric-scraper.js` | Game-wide OpenTelemetry metrics for stock builds | [docs](docs/scripts.md) |
| `remoteApi/remote-api.js` | BitWire: the whole `ns` API over JSON-RPC | [docs](docs/bitwire-game-api.md) |
| `remoteLoggerReceiver.js` | Drains the shared log port into one window | [docs](docs/scripts.md) |
| `arcade/arcade.js` | Zork I–III in-game. Self-contained, no CDN. | [docs](src/arcade/README.md) |
| `allExamples.js` | Worked examples for the shared libraries | [docs](docs/scripts.md) |

---

## Libraries

| Module | | |
|---|---|---|
| `shared/logger.ts` | `ILogger`, `LogLevel`, `Logger`, `NullLogger`, and the metrics/traces interfaces | [docs](docs/logging.md) |
| `shared/remoteLogger.ts` | Logging to a shared port so many scripts land in one window | [docs](docs/logging.md) |
| `shared/otlpLogger.ts` | `ILogger` over OpenTelemetry. Picks engine or stock at runtime. | [docs](docs/otel.md) |
| `shared/otlpClient.ts` | Pure user-space OTLP/JSON exporter. Zero script RAM. | [docs](docs/otel.md) |
| `shared/PortType.ts` | Every port number this repo claims. Add yours before you use it. | [docs](docs/coordination.md) |
| `shared/MutexLock.ts` | A cooperative mutex over a Netscript port | [docs](docs/coordination.md) |
| `shared/controller/ExecutionController.ts` | Runtime feature flags any script can read | [docs](docs/coordination.md) |
| `shared/scriptRunner.ts` | Run a script with a RAM check; optionally wait for it | [docs](docs/coordination.md) |
| `shared/serverWalker.ts` | Four shapes of the same breadth-first network walk | [docs](docs/network.md) |
| `ui/lib/dom.ts` | The one file that touches the browser realm | [docs](docs/ui-toolkit.md) |
| `ui/lib/nav.ts` | Driving the game's own sidebar | [docs](docs/ui-toolkit.md) |
| `ui/lib/augs-data.ts` | Augmentation snapshot layer behind `ui/augs.js` | [docs](docs/scripts-ui.md) |

Write against `ILogger`, not a concrete logger. That is what lets a script swap a tail logger for an
OpenTelemetry one without an edit.

---

## BitWire

A user-space Remote API. One in-game script exposes the **entire `ns` API** over JSON-RPC 2.0, with
no game modifications.

**The game dials you.** A browser cannot listen on a port, so the in-game script is the WebSocket
*client* and your tool is the *server*. There is no `connect()` on your side; you bind a port and
wait.

```
run remoteApi/remote-api.js
```

It mints a token on first run and prints it once. The token never crosses the wire. Only an HMAC
of a per-connection nonce does.

| | |
|---|---|
| `src/remoteApi/` | The game side. Protocol, sentinels, guard tables, RAM ratchet. [docs](docs/bitwire-game-api.md) |
| `sdk/` | `bitburner-bitwire-client`, the typed Node client. [docs](docs/bitwire-sdk.md) |
| `examples/bitwire-dashboard/` | A live terminal dashboard. [README](examples/bitwire-dashboard/README.md) |

```ts
const bw = await BitWire.listen({ port: 12526, token: process.env.BB_TOKEN! });
const game = await bw.waitForGame();

const money = await game.ns.getServerMoneyAvailable("n00dles");

const dash = await game.every(1000, {
  player: (ns) => ns.getPlayer(),
  home:   (ns) => ns.getServerMoneyAvailable("home"),
}, { dedupe: true });
dash.on("tick", (t) => console.log(t.values.player.skills.hacking, t.values.home));
```

Build and run the sample:

```bash
npm --prefix sdk install && npm --prefix sdk run build
cd examples/bitwire-dashboard && npm install && BB_TOKEN=<token> npm start
```

BitWire grants access to `ns`. It does **not** unlock Source-Files. Without SF-4, `singularity.*`
throws in-game and arrives as a `-32000` carrying the game's own message.

---

## Repository layout

```
src/            in-game TypeScript → out/ → synced to the game
  shared/       libraries
  ui/           in-game React windows
  remoteApi/    BitWire, game side
  arcade/       Zork
sdk/            bitburner-bitwire-client (standalone npm package)
examples/       runnable sample apps
docs/           documentation
out/            build output (gitignored, except out/arcade)
```

`out/arcade` is committed prebuilt on purpose, so the arcade can be fetched without a toolchain.

## Tests

```bash
npm --prefix sdk test          # 153 tests, no game and no network needed
```

`sdk/test/wire-contract.test.ts` reaches across into `src/remoteApi/lib/` and proves both halves of
BitWire still agree on the error table, the sentinels, and the encode/decode round trip.

## License

MIT. See [LICENSE](LICENSE).
