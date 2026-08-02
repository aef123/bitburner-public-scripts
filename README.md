# Bitburner Utility Scripts

General-purpose tooling for [Bitburner](https://github.com/bitburner-official/bitburner-src),
written in TypeScript with full intellisense, automatic build, and automatic push into the game.

This is the reusable half of my Bitburner setup. The scripts that encode how I personally play
aren't here. What's left is the part anyone can pick up:

- **[BitWire](docs/bitwire-game-api.md)**, a user-space Remote API that exposes the entire `ns` API
  over JSON-RPC, so you can drive your game from Node, Python, or an editor extension. No game
  modifications. It ships with a typed client and a
  [working sample app](examples/bitwire-dashboard). Start here. It's the most interesting thing in
  the repo.
- **Libraries you import**: logging, OpenTelemetry at zero script RAM, port coordination, network
  walking, and a toolkit for mounting real React windows into the running game.
- **Scripts you run**: three in-game windows, a contract solver, a metrics exporter, and Zork.

Everything works on a **stock game**. A few scripts need Source-File 4 (Singularity), and those say
so.

Full documentation: **[docs/](docs/README.md)**

---

## Setup

You'll need Node 18+ and Bitburner. Use VS Code or another editor with real intellisense, because
the whole point of building this way is the type checking.

```bash
npm install
```

Then run two long-lived processes, each in its own terminal:

| | Cross-platform | Windows shortcut |
|---|---|---|
| Compile `src/` into `out/` on every save | `npm run watch` | `startBuildWatcher.cmd` |
| Push `out/` into the running game | `npm run sync` | `startFileSync.cmd` |

Finally, in Bitburner go to **Options → Remote API**, enter **12525**, and hit Connect.

If it worked:

- Remote API Status goes to **Online**
- `src/` compiles to `out/`
- `out/` is pushed into the game
- `NetScriptDefinitions.d.ts` in the repo root is refreshed from your build

You can now `run` any of the scripts below.

Configuration lives in [`filesync.json`](filesync.json): the port, the `out/` folder it watches, and
`allowedFiletypes: [".js"]`. That last one is load-bearing. It's why a `.txt` sitting in the game is
never pulled back into the repo, and therefore why BitWire's token file can't end up in your git
history.

> **Two ports, deliberately different.** Filesync owns **12525**. BitWire uses **12526**. Share one
> and they'll fight over the connection.

> **The committed `NetScriptDefinitions.d.ts` came from a forked build**, so it declares a few
> things stock Bitburner doesn't. Filesync will overwrite it with whatever your game exposes, and
> nothing here breaks either way, because no script imports a fork-only type.
> (`shared/otlpLogger.ts` declares the one it needs locally and feature-detects at runtime,
> precisely so that stays true.)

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

These are real React components mounted into the game's own DOM, styled from your current theme.
Kill the script to close the window.

### Everything else

| Script | | |
|---|---|---|
| `solve-contracts.js` | Solves every coding contract on the network. Skips unknown types rather than wasting tries. | [docs](docs/scripts.md) |
| `metric-scraper.js` | Game-wide OpenTelemetry metrics for stock builds | [docs](docs/scripts.md) |
| `remoteApi/remote-api.js` | BitWire. The whole `ns` API over JSON-RPC. | [docs](docs/bitwire-game-api.md) |
| `remoteLoggerReceiver.js` | Drains the shared log port into one window | [docs](docs/scripts.md) |
| `arcade/arcade.js` | Zork I, II and III in-game. Self-contained, no CDN. | [docs](src/arcade/README.md) |
| `allExamples.js` | Worked examples for the shared libraries | [docs](docs/scripts.md) |

---

## Libraries

| Module | | |
|---|---|---|
| `shared/logger.ts` | `ILogger`, `LogLevel`, `Logger`, `NullLogger`, and the metrics/traces interfaces | [docs](docs/logging.md) |
| `shared/remoteLogger.ts` | Logging to a shared port so many scripts land in one window | [docs](docs/logging.md) |
| `shared/otlpLogger.ts` | `ILogger` over OpenTelemetry. Engine or stock, it picks. | [docs](docs/otel.md) |
| `shared/otlpClient.ts` | Pure user-space OTLP/JSON exporter. Zero script RAM. | [docs](docs/otel.md) |
| `shared/PortType.ts` | Every port number this repo claims. Add yours before you use it. | [docs](docs/coordination.md) |
| `shared/MutexLock.ts` | A cooperative mutex over a Netscript port | [docs](docs/coordination.md) |
| `shared/controller/ExecutionController.ts` | Runtime feature flags any script can read | [docs](docs/coordination.md) |
| `shared/scriptRunner.ts` | Run a script with a RAM check; optionally wait for it | [docs](docs/coordination.md) |
| `shared/serverWalker.ts` | Four shapes of the same breadth-first network walk | [docs](docs/network.md) |
| `ui/lib/dom.ts` | The one file that touches the browser realm | [docs](docs/ui-toolkit.md) |
| `ui/lib/nav.ts` | Driving the game's own sidebar | [docs](docs/ui-toolkit.md) |
| `ui/lib/augs-data.ts` | Augmentation snapshot layer behind `ui/augs.js` | [docs](docs/scripts-ui.md) |

Write against `ILogger`, not a concrete logger. That's what lets a script swap a tail logger for an
OpenTelemetry one without an edit.

---

## BitWire

A user-space Remote API. One in-game script exposes the **entire `ns` API** over JSON-RPC 2.0, with
no game modifications.

**The game dials you.** A browser can't listen on a port, so the in-game script is the WebSocket
*client* and your tool is the *server*. There's no `connect()` on your side. You bind a port and
wait. Everything surprising about this API comes back to that one fact.

```
run remoteApi/remote-api.js
```

It mints a token on first run and prints it once. The token never crosses the wire. Only an HMAC of
a per-connection nonce does.

| | |
|---|---|
| `src/remoteApi/` | The game side. Protocol, sentinels, guard tables, RAM ratchet. [docs](docs/bitwire-game-api.md) |
| `sdk/` | `bitburner-bitwire-client`, the typed Node client. [docs](docs/bitwire-sdk.md) |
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

One thing to be clear about: BitWire grants access to `ns`. It does **not** unlock Source-Files.
Without SF-4, `singularity.*` throws in-game and comes back as a `-32000` carrying the game's own
message.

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

The one worth knowing about is `sdk/test/wire-contract.test.ts`. It reaches across into
`src/remoteApi/lib/` and proves both halves of BitWire still agree on the error table, the
sentinels, and the encode/decode round trip. Change one side without the other and it goes red,
which is exactly what you want from two codebases that can't import each other.

## License

MIT. See [LICENSE](LICENSE).
