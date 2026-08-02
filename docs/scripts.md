# Scripts

Scripts that run inside the game. The in-game windows have their own page:
[scripts-ui.md](scripts-ui.md).

| Script | Needs SF-4 | |
|---|---|---|
| `solve-contracts.js` | no | Solves every coding contract on the network |
| `metric-scraper.js` | partly | Game-wide OpenTelemetry metrics |
| `remoteLoggerReceiver.js` | no | Drains the shared log port into one window |
| `remoteApi/remote-api.js` | no | [BitWire](bitwire-game-api.md): the whole `ns` API over JSON-RPC |
| `arcade/arcade.js` | no | Zork I–III, in-game and self-contained |
| `allExamples.js` | no | Usage examples for the shared libraries |

---

## solve-contracts.js: contract solving without failed attempts

```
run solve-contracts.js                  loop forever, solving as they appear
run solve-contracts.js --once           single pass, then exit
run solve-contracts.js --dry            print answers, submit nothing
run solve-contracts.js --interval 30000 loop delay in ms (default 10000)
run solve-contracts.js --host n00       only scan one host
run solve-contracts.js --quiet          don't print each SOLVED line
```

Crawls the whole network and, for every `.cct` file, reads its type and data, computes the answer,
and submits it. Loops by default, rescanning for new contracts, so it can run continuously
alongside other scripts.

Every solver is ported 1:1 from the game's own source, so the output matches the grader exactly.

**Unknown contract types are skipped, never attempted.** Contracts have a limited number of tries
and are destroyed once the tries are exhausted, so a wrong answer is worse than no answer.

Run `--dry` after modifying a solver. It prints answers without submitting them, so a broken solver
consumes no tries.

---

## metric-scraper.js: game-wide metrics

```
run metric-scraper.js
run metric-scraper.js --interval 5000
run metric-scraper.js --endpoint http://localhost:4318
```

Run it on home and leave it running. It polls the ns API and emits OpenTelemetry metrics for the
whole game (money, skills, karma, HP, income by source, script counts, server RAM, faction
reputation, and the full gang picture) with no per-script instrumentation.

**On a forked engine build it exits immediately**, because the engine auto-captures this already and
a userspace scraper would double-count.

Singularity-gated metrics (faction reputation) are feature-detected once and skipped with a log line
when SF-4 is absent. Gang metrics are skipped when no gang exists. Every metric carries a
`{bitnode}` attribute.

**The income counter only measures what happens while it runs.** It diffs
`ns.getMoneySources().sinceInstall` each pass and counts positive deltas per source; negative
deltas are expenses and are ignored. The first pass records a baseline silently, so income earned
before the script started does not appear.

The full metric list and collector setup are in [otel.md](otel.md), including the CORS requirement,
which breaks the export silently when it is unmet.

---

## remoteLoggerReceiver.js: one window for the whole fleet

```
run remoteLoggerReceiver.js
```

Opens its own tail and drains `PortType.GLOBAL_LOGGER` every second, so output from scripts
scattered across many servers lands in one place.

**Draining is destructive. Run exactly one receiver.** A second receiver does not duplicate the
stream, it takes half of it. A `RemoteLogger` with nothing draining silently drops messages once the
port fills; it does not buffer them until a reader appears.

See [logging.md](logging.md) for the writing side, and for the conditions under which this is the
right tool rather than routine logging.

---

## remoteApi/remote-api.js: BitWire

```
run remoteApi/remote-api.js
run remoteApi/remote-api.js --url ws://localhost:12526
run remoteApi/remote-api.js --wss --url wss://relay.example:9443
run remoteApi/remote-api.js --ram 1024
```

Exposes the entire `ns` API over JSON-RPC 2.0, so an external tool can drive the game.

**The game dials out.** A browser cannot listen on a port, so this script is the WebSocket client
and the external tool is the server. On first run it mints a token, writes it to
`home:remote-api.token.txt`, and prints it once.

Full protocol reference in [bitwire-game-api.md](bitwire-game-api.md), the typed Node client in
[bitwire-sdk.md](bitwire-sdk.md), and a working consumer in
[`examples/bitwire-dashboard`](../examples/bitwire-dashboard).

---

## arcade/arcade.js: Zork

```
run arcade/arcade.js
```

A complete Infocom Z-machine in-game: Zork I–III, self-contained with no CDN fetch and no
`wget`. It builds and syncs like everything else here.

It has its own documentation: [`src/arcade/README.md`](../src/arcade/README.md).

---

## allExamples.js

```
run allExamples.js
run allExamples.js --Count
```

Worked usage examples for `Logger`, `RemoteLogger`, `ScriptRunner`, and `ExecutionController`. The
script is a reference for the shared libraries rather than a tool. It shows how the pieces described
in [logging.md](logging.md) and [coordination.md](coordination.md) fit together.

## See also

- [scripts-ui.md](scripts-ui.md): the in-game windows
- [logging.md](logging.md) · [otel.md](otel.md) · [coordination.md](coordination.md) · [network.md](network.md)
