# Logging

`shared/logger.ts` · `shared/remoteLogger.ts` · `remoteLoggerReceiver.ts`

Three loggers behind one interface. Pick by where you want the output to land:

| You want | Use | Output |
|---|---|---|
| Ordinary script logging with a verbosity dial | `Logger` | this script's tail (and terminal for warnings/errors) |
| Several scripts' output centralized in one window | `RemoteLogger` | a shared Netscript port, drained by `remoteLoggerReceiver.js` |
| Logs, metrics and traces in a real observability stack | `OtlpLogger` | an OTLP collector — see [otel.md](otel.md) |
| Nothing at all | `NullLogger` | discarded |

## The interface

**Always type your variables as `ILogger`, never as the concrete class.** That is the whole point
of the abstraction: a script written against `ILogger` can be handed a `Logger` today and an
`OtlpLogger` tomorrow without touching a line of it.

```ts
import { ILogger, Logger, LogLevel } from "shared/logger";

const log: ILogger = new Logger(ns, LogLevel.INFO);
log.log("rooted n00dles", LogLevel.INFO);
```

`ILogger` is three things:

```ts
interface ILogger {
  log(message: string, level: LogLevel): boolean;
  readonly metrics: ILoggerMetrics;   // counter / upDownCounter / gauge / histogram
  readonly traces: ILoggerTraces;     // startSpan / endSpan / spanEvent / setSpanAttributes
}
```

`log()` returns whether the message passed the level filter, which is occasionally useful for
skipping expensive string building.

`metrics` and `traces` are shaped **exactly** like `ns.telemetry.metrics` and `ns.telemetry.traces`
on a forked engine. That is deliberate — it means the fork's own objects can be handed straight
through with no adapter. On loggers with no telemetry backend they are `NOOP_METRICS` and
`NOOP_TRACES`, so instrumentation you write once is safe to leave in place on every build.

### Levels

```
ERROR = 0   WARNING = 1   INFO = 2   VERBOSE = 3   DEBUG = 4   GLOBAL = 100
```

A message is emitted when `level <= configured level`. `GLOBAL` is the exception: it always
prints, and prints **unprefixed** — no `[INFO]` tag. Use it for output that is the script's actual
product (a table, a report) rather than a diagnostic.

## Logger

```ts
new Logger(ns, level = LogLevel.ERROR, logToTerminal = false)
```

Writes to the script's own tail via `ns.print`. `ERROR` and `WARNING` **also** go to the terminal
regardless of `logToTerminal` — the reasoning being that if something broke, you should not have to
know which tail to open to find out. Set `logToTerminal: true` to send everything to the terminal.

`logLevel` is a setter, so verbosity can be turned up at runtime:

```ts
const log = new Logger(ns, LogLevel.INFO);
log.logLevel = LogLevel.DEBUG;
```

The convention across this repo is a `--logLevel` flag wired straight to the constructor:

```ts
const flags = ns.flags([["logLevel", 2]]);
const log: ILogger = new Logger(ns, flags.logLevel as LogLevel);
```

## RemoteLogger

Writes to a shared Netscript port instead of a tail, so many scripts running on many servers land
in one output window.

```ts
import { RemoteLogger } from "shared/remoteLogger";

const log = RemoteLogger.CreateLogger(ns, LogLevel.INFO, false, "metric-scraper");
log.log("bought Formulas.exe for $5.000b", LogLevel.INFO);
```

`CreateLogger` is the shortcut you want: it builds a `RemoteLogger` on `PortType.GLOBAL_LOGGER` and
attaches a local `Logger` so the message appears in both places. The `context` string is prefixed to
every line, which is what makes a merged stream readable.

To read the stream, run the receiver once and leave it:

```
run remoteLoggerReceiver.js
```

It opens its own tail, constructs a `RemoteLogReader` on `PortType.GLOBAL_LOGGER`, and drains the
port every second.

### What this is actually for

The motivating problem was money disappearing. With scripts independently buying Hacknet upgrades,
sleeve augmentations, servers, and home RAM, "where did my money go" meant opening six tails and
correlating timestamps by eye.

Logging every purchase through the `RemoteLogger` turns that into one window with every spend in
it, in order. That is the pattern worth copying: use the remote logger for the **small number of
events you want to see across the whole fleet**, and ordinary `Logger` for everything else. Route
routine per-pass chatter through it and you have rebuilt the problem you were solving.

### Draining is destructive

`RemoteLogReader.drainLogs()` empties the port. Exactly one reader per port — a second receiver
does not duplicate the stream, it steals half of it.

Netscript ports are also bounded. If nothing is draining, writes are silently dropped once the
queue fills. A `RemoteLogger` with no receiver running loses messages; it does not buffer them
until one appears.

## Choosing a port

Ports are shared global state and nothing stops two unrelated scripts from picking the same number.
`shared/PortType.ts` exists so they do not — see [coordination.md](coordination.md).

## See also

- [otel.md](otel.md) — `OtlpLogger`, the same interface pointed at an OpenTelemetry collector
- [coordination.md](coordination.md) — `PortType`, `MutexLock`, `ExecutionController`
