# OpenTelemetry — logs, metrics and traces

`shared/otlpLogger.ts` · `shared/otlpClient.ts` · `metric-scraper.ts`

Ship your game's telemetry to a real observability stack. Grafana dashboards of your money curve,
traces of a batch pipeline, counters per hacked server — all of it, from inside Bitburner, at **zero
script RAM cost**.

Two backends, one API. You do not have to know which one you are on.

## Start here: OtlpLogger

```ts
import { ILogger, LogLevel } from "shared/logger";
import { OtlpLogger } from "shared/otlpLogger";

const log: ILogger = new OtlpLogger(ns, { level: LogLevel.INFO });

log.log("rooted n00dles", LogLevel.INFO);
log.metrics.counter("batches", 1, { target: "joesguns" });
log.metrics.gauge("home.ram_used", ns.getServerUsedRam("home"));

const span = log.traces.startSpan("batch-pass");
// …work…
log.traces.endSpan(span);
```

It is an `ILogger`, so it drops into anything already written against that interface — see
[logging.md](logging.md).

```ts
interface OtlpLoggerConfig {
  level?: LogLevel;          // default INFO
  echoToScriptLog?: boolean; // default true — also ns.print to this script's tail
  endpoint?: string;         // stock build only; default http://localhost:4318
  serviceName?: string;      // stock build only
}
```

### It picks its backend once, at construction

| Build | Backend | Notes |
|---|---|---|
| **Engine** — a fork exposing `ns.telemetry` | The game's own pipeline | The engine also auto-captures its own metrics and script logs. No scraper needed. |
| **Stock** — no `ns.telemetry` | `OtlpClient` (below) | Pure user-space. Pair with `metric-scraper.js` for game-wide metrics. |

The detection is a feature check on `ns.telemetry`, and the `NSTelemetry` interface is declared
locally inside `otlpLogger.ts` rather than imported. That matters: it means the file **compiles
against stock Netscript definitions**, so this repo works on an unmodified game. Importing a
fork-only type from `NetScriptDefinitions.d.ts` is exactly the trap the previous version fell into
— the moment filesync pulled stock definitions down from an unforked game, every script that logged
stopped building.

Level filtering and tail echo are handled once, here. On the stock path the underlying client is
deliberately configured not to re-filter or re-echo.

## OtlpClient — the stock-build backend

A complete user-space OTLP/JSON exporter. You rarely construct it directly; `OtlpLogger` does it
for you. Reach for it when you want a second service name (which is what `metric-scraper.js` does)
or explicit control over batching.

```ts
import { DEFAULT_OTLP_ENDPOINT, OtlpClient } from "shared/otlpClient";

const otel = new OtlpClient(ns, {
  endpoint: DEFAULT_OTLP_ENDPOINT,   // http://localhost:4318
  serviceName: "bitburner",
  flushIntervalMs: 10000,
});

otel.metrics.gauge("player.money", ns.getServerMoneyAvailable("home"));
await otel.flush();
```

It formats OTLP/JSON and POSTs to `${endpoint}/v1/logs`, `/v1/metrics`, and `/v1/traces`. Buffers
flush on batch size, on `flushIntervalMs`, on an explicit `flush()`, and best-effort on `ns.atExit`.

### Why it costs no RAM

Bitburner scripts run as ES modules in the page realm, so the browser's global `fetch` is in scope
— and a bare `fetch(...)` reference is not in the RAM cost table. The file also never names `window`
or `document`, which would cost 25 GB each under static analysis (same trap as
[ui-toolkit.md](ui-toolkit.md)).

**Preserve both properties if you edit this file.** Neither failure is visible until runtime.

Config worth knowing:

| Option | Default | |
|---|---|---|
| `endpoint` | `http://localhost:4318` | Base URL; per-signal paths appended |
| `serviceName` | `bitburner-scripts` | Resource `service.name` |
| `level` | `INFO` | Logs only — metrics and traces always emit |
| `maxBatch` | 64 | Flush when this many records buffer |
| `flushIntervalMs` | 5000 | Flush this often regardless |
| `includeScriptInfo` | `true` | Auto-tag with pid/filename/server/args |
| `resourceAttributes`, `headers`, `histogramBounds`, `echoToScriptLog` | — | |

## metric-scraper.js — turnkey game metrics

On a stock build, `OtlpLogger` gets *your scripts'* telemetry out. It does not know anything about
the game itself. `metric-scraper.js` fills that gap: run it on home, leave it, and get a live
picture of your whole game with no per-script instrumentation.

```
run metric-scraper.js
run metric-scraper.js --interval 5000 --endpoint http://localhost:4318
```

**On an engine build it exits immediately** — the engine auto-captures this already, so a userspace
scraper would double-count.

Everything it emits carries a `{bitnode}` attribute and the service name `bitburner`:

| Metric | Type | |
|---|---|---|
| `bitburner.player.money` | gauge | |
| `bitburner.player.skill` | gauge | per `{skill}` |
| `bitburner.player.karma` | gauge | |
| `bitburner.player.hp.current` / `.max` | gauge | |
| `bitburner.player.income` | counter | per `{source}` |
| `bitburner.scripts.running` | gauge | network-wide |
| `bitburner.servers.ram_used` / `.ram_total` | gauge | owned servers |
| `bitburner.faction.reputation` | gauge | per `{faction}` — **needs SF-4** |
| `bitburner.gang.*` | gauge | respect, wanted level and penalty, territory, power, gain rates, member count |
| `bitburner.gang.member.stat` | gauge | per `{member, stat}` |
| `bitburner.gang.member.earned_respect` | gauge | per `{member}` |
| `bitburner.gang.faction_reputation` | gauge | **needs SF-4** |

Singularity is feature-detected once at startup and its metrics skipped (with a log line) when SF-4
is absent. Gang metrics are skipped when you have no gang.

**The income counter measures only what happens while it runs.** It diffs
`ns.getMoneySources().sinceInstall` each pass and counts positive deltas per source; negative
deltas are expenses and are ignored. The first pass records a baseline and emits nothing, so income
earned before you started the scraper does not appear.

## Setting up a collector

Any OTLP/HTTP receiver on `:4318` works. The one thing that is not optional:

**Your collector must allow the browser's origin via CORS.** The game runs in a browser, so the
browser blocks the POST before it ever leaves — you will see nothing at the collector and no error
worth reading in the game. If telemetry is silently missing, check CORS first.

A minimal `otelcol-contrib` receiver config:

```yaml
receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318
        cors:
          allowed_origins:
            - "https://bitburner-official.github.io"
            - "http://localhost:8000"
            - "file://"
```

Steam/Electron builds and self-hosted copies send different origins. Add whichever yours uses.

## Picking a path

| Situation | Do this |
|---|---|
| Stock game, want script telemetry | `OtlpLogger` — it falls back automatically |
| Stock game, want game-wide metrics | Also `run metric-scraper.js` |
| Forked engine with `ns.telemetry` | `OtlpLogger`. Do not run the scraper. |
| No collector at all | `Logger` from [logging.md](logging.md) |

## See also

- [logging.md](logging.md) — the `ILogger` interface both share
- [scripts-hacking.md](scripts-hacking.md) — the scripts worth instrumenting first
