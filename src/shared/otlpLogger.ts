import { NS } from "../../NetScriptDefinitions";
import { ILogger, ILoggerMetrics, ILoggerTraces, LogLevel } from "shared/logger";
import { DEFAULT_OTLP_ENDPOINT, OtlpClient } from "shared/otlpClient";

/**
 * ILogger that ships logs, metrics, and traces to an OpenTelemetry collector, picking its
 * backend once at construction so caller scripts never have to know which build they run on:
 *
 *   - Engine build (fork with ns.telemetry — all 0 GB): logs/metrics/traces ride the game's
 *     own pipeline. The engine also auto-captures its own metrics and script logs, so no
 *     scraper script is needed.
 *   - Stock build (no ns.telemetry): falls back to the pure user-space OtlpClient, which
 *     POSTs OTLP/JSON straight to the collector via `fetch` (0 RAM). Pair it with
 *     metric-scraper.js for game-wide metrics.
 *
 *   const log: ILogger = new OtlpLogger(ns, { level: LogLevel.INFO });
 *   log.log("rooted n00dles", LogLevel.INFO);
 *   log.metrics.counter("batches", 1, { target });
 *   const span = log.traces.startSpan("pass");  ...  log.traces.endSpan(span);
 *
 * Both backends expose the identical surface: log(message, level) + `.metrics` + `.traces`.
 * `log()` routes by level to the backend's debug/info/warn/error sink. Level filtering and
 * tail echo are handled here once (the script backend is configured not to re-echo/re-filter).
 */

/** Common log sink shared by ns.telemetry.logs and OtlpClient.logs. */
interface LogSink {
  error(message: string): void;
  warn(message: string): void;
  debug(message: string): void;
  info(message: string): void;
}

/** Shape of the engine's `ns.telemetry` on a fork that exposes it. Declared locally so this
 *  file compiles against stock definitions (which omit it); the constructor feature-detects. */
interface NSTelemetry {
  metrics: ILoggerMetrics;
  traces: ILoggerTraces;
  logs?: LogSink;
}

export interface OtlpLoggerConfig {
  /** Drop log() calls above this verbosity. Default INFO. */
  level?: LogLevel;
  /** Also ns.print each emitted log to the script's own tail. Default true. */
  echoToScriptLog?: boolean;
  /** Collector base URL for the stock-build script backend. Ignored on the engine build. */
  endpoint?: string;
  /** Resource service.name for the stock-build script backend. Ignored on the engine build. */
  serviceName?: string;
}

export class OtlpLogger implements ILogger {
  readonly metrics: ILoggerMetrics;
  readonly traces: ILoggerTraces;
  private readonly ns: NS;
  private readonly logSink: LogSink | null;
  private level: LogLevel;
  private readonly echo: boolean;

  constructor(ns: NS, config: OtlpLoggerConfig = {}) {
    this.ns = ns;
    this.level = config.level ?? LogLevel.INFO;
    this.echo = config.echoToScriptLog ?? true;

    const telemetry = (ns as { telemetry?: NSTelemetry }).telemetry ?? null;
    if (telemetry) {
      // Engine build — logs/metrics/traces ride ns.telemetry.*
      this.metrics = telemetry.metrics;
      this.traces = telemetry.traces;
      this.logSink = telemetry.logs ?? null;
    } else {
      // Stock build — pure user-space fetch exporter. This logger owns level filtering and
      // tail echo, so the client is told not to re-echo or re-filter (permissive DEBUG level).
      const client = new OtlpClient(ns, {
        endpoint: config.endpoint ?? DEFAULT_OTLP_ENDPOINT,
        serviceName: config.serviceName,
        level: LogLevel.DEBUG,
        echoToScriptLog: false,
      });
      this.metrics = client.metrics;
      this.traces = client.traces;
      this.logSink = client.logs;
    }
  }

  set logLevel(level: LogLevel) {
    this.level = level;
  }

  log(message: string, level: LogLevel = LogLevel.INFO): boolean {
    if (!(level === LogLevel.GLOBAL || level <= this.level)) return false;

    if (this.echo) {
      this.ns.print(level === LogLevel.GLOBAL ? message : `[${LogLevel[level]}] ${message}`);
    }

    const logs = this.logSink;
    if (logs) {
      switch (level) {
        case LogLevel.ERROR:
          logs.error(message);
          break;
        case LogLevel.WARNING:
          logs.warn(message);
          break;
        case LogLevel.VERBOSE:
        case LogLevel.DEBUG:
          logs.debug(message);
          break;
        default: // INFO, GLOBAL
          logs.info(message);
          break;
      }
    }
    return true;
  }
}
