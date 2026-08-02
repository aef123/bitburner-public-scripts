# Bitburner Utility Scripts

General-purpose tooling for [Bitburner](https://github.com/bitburner-official/bitburner-src),
written in TypeScript with full intellisense, automatic build, and automatic push into the game.

Three things live here:

- **Scripts you run** — hacking orchestrators, batch managers, gang tools, faction grinders.
- **Libraries you import** — logging, OpenTelemetry, port coordination, network walking, an
  in-game React UI toolkit.
- **[BitWire](docs/bitwire-game-api.md)** — a user-space Remote API that exposes the entire `ns`
  API over JSON-RPC, so you can drive your game from Node, Python, or an editor extension. With a
  typed client and a [working sample app](examples/bitwire-dashboard).

Everything works on a **stock game**. A few scripts need Source-File 4 (Singularity) and say so.

Full documentation: **[docs/](docs/README.md)**

---

## Setup

**Prerequisites:** Node, and Bitburner. VS Code or another intellisense-capable editor is strongly
recommended.

These instructions assume Windows.

1. `npm install`
2. From a new command prompt, run **`startBuildWatcher.cmd`**. It will error the first time saying
   `NetScriptDefinitions` is missing. That is expected — the definitions arrive in step 4.
3. From another command prompt, run **`startFileSync.cmd`**. Note the port; it should be **12525**
   unless you changed `filesync.json`.
4. In Bitburner, go to **Options → Remote API**, enter that port, and hit Connect.

If that worked:

- Remote API Status goes to **Online**
- `NetScriptDefinitions.d.ts` appears in the repo root
- `src/` compiles to `out/`
- `out/` is pushed into the game

You can now `run` any of the scripts below.

> BitWire uses port **12526**, deliberately not 12525. Filesync owns 12525 and the two would fight
> over the connection.

### Import rules

For imports to work in both TypeScript at build time and Bitburner at runtime:

- **No file extensions** on import lines.
- Reference `NetScriptDefinitions` by path **relative to the importing script**
  (`../../NetScriptDefinitions.d.ts`).
- Reference everything else by **full path from `src/`** (`shared/logger`, `ui/lib/dom`).

---

## Scripts

### Making money

| Script | | |
|---|---|---|
| `auto-hack.js` | Beginner orchestrator: roots, syncs, and spreads workers across multiple targets | [docs](docs/scripts-hacking.md) |
| `batch-manager.js` | HWGW batching across the whole fleet. The serious one. | [docs](docs/scripts-hacking.md) |
| `batch-controller.js` | One host, one target. Normally launched by the manager. | [docs](docs/scripts-hacking.md) |
| `solve-contracts.js` | Solves every coding contract on the network. Skips unknown types rather than wasting tries. | [docs](docs/scripts-hacking.md) |
| `share.js` | Trades hacking throughput for faction reputation. No SF-4. | [docs](docs/scripts-hacking.md) |

Don't run `auto-hack` and `batch-manager` together — they compete for the same RAM.

### Progression

| Script | | |
|---|---|---|
| `factions.js` | Window: every faction, its requirements, your live progress, a Join button | SF-4 · [docs](docs/scripts-progression.md) |
| `company-factions.js` | Grinds every megacorp faction, taking promotions as they're earned | SF-4 · [docs](docs/scripts-progression.md) |
| `aug-grind.js` | A full augmentation run: rep, buy, NeuroFlux, home RAM, install | SF-4 · [docs](docs/scripts-progression.md) |
| `bootstrap.js` | Post-augmentation restart: income, training, programs, crime | [docs](docs/scripts-hacking.md) |
| `launcher.js` | Post-install relauncher, chained by `aug-grind` | [docs](docs/scripts-hacking.md) |
| `list-crime-ev.js` | Crime planner: EV per second and the training needed for each success rate | [docs](docs/scripts-progression.md) |
| `darknet-commands.js` | Manual runner for the `ns.dnet.*` API | [docs](docs/scripts-progression.md) |

### Gang

| Script | | |
|---|---|---|
| `gang-task.js` | Assign every member to one task. Validates the name first. | [docs](docs/scripts-gang.md) |
| `gang-equip.js` | Buys all equipment for everyone, cheapest-first so a tight budget spreads evenly | [docs](docs/scripts-gang.md) |

### Windows and utilities

| Script | | |
|---|---|---|
| `ui/palette.js` | Ctrl+K fuzzy page-jump palette | [docs](docs/scripts-ui.md) |
| `ui/augs.js` | Augmentation marketplace, sorted by what you can actually get | SF-4 · [docs](docs/scripts-ui.md) |
| `ui/reset.js` | Unloads everything the UI scripts did | [docs](docs/scripts-ui.md) |
| `server-tree.js` | The network as a tree, with status per server | [docs](docs/scripts-hacking.md) |
| `goto.js` | Find a server and print — or walk — the path to it | [docs](docs/scripts-hacking.md) |
| `buy-cloud-servers.js` | Cloud server pricing table, and bulk purchase | [docs](docs/scripts-hacking.md) |
| `metric-scraper.js` | Game-wide OpenTelemetry metrics for stock builds | [docs](docs/otel.md) |
| `remoteLoggerReceiver.js` | Drains the shared log port into one window | [docs](docs/logging.md) |
| `arcade/arcade.js` | Zork I–III in-game. Self-contained, no CDN. | [docs](src/arcade/README.md) |

---

## Libraries

| Module | | |
|---|---|---|
| `shared/logger.ts` | `ILogger`, `LogLevel`, `Logger`, `NullLogger`, and the metrics/traces interfaces | [docs](docs/logging.md) |
| `shared/remoteLogger.ts` | Logging to a shared port so many scripts land in one window | [docs](docs/logging.md) |
| `shared/otlpLogger.ts` | `ILogger` over OpenTelemetry. Engine or stock — it picks. | [docs](docs/otel.md) |
| `shared/otlpClient.ts` | Pure user-space OTLP/JSON exporter. Zero script RAM. | [docs](docs/otel.md) |
| `shared/PortType.ts` | Every port number this repo claims. Add yours before you use it. | [docs](docs/coordination.md) |
| `shared/MutexLock.ts` | A cooperative mutex over a Netscript port | [docs](docs/coordination.md) |
| `shared/controller/ExecutionController.ts` | Runtime feature flags any script can read | [docs](docs/coordination.md) |
| `shared/scriptRunner.ts` | Run a script with a RAM check; optionally wait for it | [docs](docs/coordination.md) |
| `shared/serverWalker.ts` | Four shapes of the same breadth-first network walk | [docs](docs/servers-and-batching.md) |
| `shared/batchMath.ts` | HWGW thread and RAM math | [docs](docs/servers-and-batching.md) |
| `ui/lib/dom.ts` | The one file that touches the browser realm | [docs](docs/ui-toolkit.md) |
| `ui/lib/nav.ts` | Driving the game's own sidebar | [docs](docs/ui-toolkit.md) |

Write against `ILogger`, not a concrete logger. That is what lets a script swap a tail logger for an
OpenTelemetry one without an edit.

---

## BitWire

A user-space Remote API. One in-game script exposes the **entire `ns` API** over JSON-RPC 2.0 — no
game modifications.

**The game dials you.** A browser cannot listen on a port, so the in-game script is the WebSocket
*client* and your tool is the *server*. There is no `connect()` on your side; you bind a port and
wait.

```
run remoteApi/remote-api.js
```

It mints a token on first run and prints it once. The token never crosses the wire — only an HMAC
of a per-connection nonce does.

| | |
|---|---|
| `src/remoteApi/` | The game side. Protocol, sentinels, guard tables, RAM ratchet. [docs](docs/bitwire-game-api.md) |
| `sdk/` | `bitburner-bitwire-client` — the typed Node client. [docs](docs/bitwire-sdk.md) |
| `examples/bitwire-dashboard/` | A live terminal dashboard. Start here. [README](examples/bitwire-dashboard/README.md) |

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

BitWire grants access to `ns` — it does **not** unlock Source-Files. Without SF-4, `singularity.*`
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

MIT — see [LICENSE](LICENSE).
