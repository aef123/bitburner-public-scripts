# Logging

`shared/logger.ts` · `shared/remoteLogger.ts` · `remoteLoggerReceiver.ts`

Three loggers behind one interface. Select by where the output should land:

| You want | Use | Output |
|---|---|---|
| Ordinary script logging with a verbosity dial | `Logger` | this script's tail (and terminal for warnings/errors) |
| Several scripts' output centralized in one window | `RemoteLogger` | a shared Netscript port, drained by `remoteLoggerReceiver.js` |
| Logs, metrics and traces in a real observability stack | `OtlpLogger` | an OTLP collector (see [otel.md](otel.md)) |
| Nothing at all | `NullLogger` | discarded |

## The interface

**Type variables as `ILogger`, never as the concrete class.** A script written against `ILogger`
can be handed a `Logger` today and an `OtlpLogger` later with no edit to the script itself.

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

`log()` returns whether the message passed the level filter, which lets a caller skip expensive
string building.

`metrics` and `traces` are shaped **exactly** like `ns.telemetry.metrics` and `ns.telemetry.traces`
on a forked engine, so the fork's own objects can be passed straight through with no adapter. On
loggers with no telemetry backend they are `NOOP_METRICS` and `NOOP_TRACES`. Instrumentation
written once is therefore safe to leave in place on every build.

### Levels

```
ERROR = 0   WARNING = 1   INFO = 2   VERBOSE = 3   DEBUG = 4   GLOBAL = 100
```

A message is emitted when `level <= configured level`. `GLOBAL` is the exception: it always
prints, and prints **unprefixed**, with no `[INFO]` tag. Use `GLOBAL` for output that is the
script's actual product (a table, a report) rather than a diagnostic.

## Logger

```ts
new Logger(ns, level = LogLevel.ERROR, logToTerminal = false)
```

Writes to the script's own tail via `ns.print`. `ERROR` and `WARNING` **also** go to the terminal
regardless of `logToTerminal`, so a failure is visible without knowing which tail to open. Set
`logToTerminal: true` to send everything to the terminal.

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

`CreateLogger` builds a `RemoteLogger` on `PortType.GLOBAL_LOGGER` and attaches a local `Logger`, so
each message appears in both places. The `context` string is prefixed to every line, which keeps a
merged stream readable.

To read the stream, run the receiver once and leave it:

```
run remoteLoggerReceiver.js
```

It opens its own tail, constructs a `RemoteLogReader` on `PortType.GLOBAL_LOGGER`, and drains the
port every second.

### Intended use

The motivating case is spend tracking. With scripts independently buying Hacknet upgrades, sleeve
augmentations, servers, and home RAM, accounting for a drop in money means opening six tails and
correlating timestamps by eye.

Logging every purchase through the `RemoteLogger` reduces that to one window holding every spend,
in order. Route through the remote logger the **small number of events that need to be visible
across the whole fleet**, and use an ordinary `Logger` for everything else. Routing routine
per-pass chatter through the remote logger recreates the problem the merged stream solves.

### Draining is destructive

`RemoteLogReader.drainLogs()` empties the port. Run exactly one reader per port. A second receiver
does not duplicate the stream, it takes half of it.

Netscript ports are also bounded. If nothing is draining, writes are silently dropped once the
queue fills. A `RemoteLogger` with no receiver running loses messages; it does not buffer them
until one appears.

## Choosing a port

Ports are shared global state and nothing stops two unrelated scripts from picking the same number.
`shared/PortType.ts` exists to prevent that. See [coordination.md](coordination.md).

## See also

- [otel.md](otel.md): `OtlpLogger`, the same interface pointed at an OpenTelemetry collector
- [coordination.md](coordination.md): `PortType`, `MutexLock`, `ExecutionController`
