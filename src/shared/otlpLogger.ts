import { NS, NSTelemetry } from "../../NetScriptDefinitions";
import { ILogger, ILoggerMetrics, ILoggerTraces, LogLevel, NOOP_METRICS, NOOP_TRACES } from "shared/logger";

/**
 * ILogger backed by the engine's built-in OpenTelemetry support
 * (ns.telemetry.* — all 0 GB RAM). Logs, metrics, and traces ship through
 * the game's own pipeline to whatever sinks are enabled (in-game console,
 * stdout/stderr, OTLP endpoint); the engine also auto-captures its own
 * metrics and script logs, so no scraper script is needed.
 *
 *   const log: ILogger = new OtlpLogger(ns, { level: LogLevel.INFO });
 *   log.log("rooted n00dles", LogLevel.INFO);
 *   log.metrics.counter("batches", 1, { target });
 *   const span = log.traces.startSpan("pass");  ...  log.traces.endSpan(span);
 *
 * `metrics` and `traces` ARE ns.telemetry.metrics/.traces (identical shape to
 * the ILogger interfaces), so spans/metrics pass straight through. Level
 * filtering applies to log() only — the engine additionally applies its own
 * configured level and rate caps. Logs echo to the script's tail by default
 * (echoToScriptLog: false to disable). On a build without ns.telemetry
 * everything degrades gracefully: tail-echo logging, no-op metrics/traces.
 */

export interface OtlpLoggerConfig {
  /** Drop log() calls above this verbosity. Default INFO. */
  level?: LogLevel;
  /** Also ns.print each emitted log to the script's own tail. Default true. */
  echoToScriptLog?: boolean;
}

export class OtlpLogger implements ILogger {
  readonly metrics: ILoggerMetrics;
  readonly traces: ILoggerTraces;
  private readonly ns: NS;
  private readonly telemetry: NSTelemetry | null;
  private level: LogLevel;
  private readonly echo: boolean;

  constructor(ns: NS, config: OtlpLoggerConfig = {}) {
    this.ns = ns;
    this.level = config.level ?? LogLevel.INFO;
    this.echo = config.echoToScriptLog ?? true;
    // Feature-detect: stock builds have no ns.telemetry — degrade to tail-only.
    this.telemetry = (ns as { telemetry?: NSTelemetry }).telemetry ?? null;
    this.metrics = this.telemetry?.metrics ?? NOOP_METRICS;
    this.traces = this.telemetry?.traces ?? NOOP_TRACES;
  }

  set logLevel(level: LogLevel) {
    this.level = level;
  }

  log(message: string, level: LogLevel = LogLevel.INFO): boolean {
    if (!(level === LogLevel.GLOBAL || level <= this.level)) return false;

    if (this.echo) {
      this.ns.print(level === LogLevel.GLOBAL ? message : `[${LogLevel[level]}] ${message}`);
    }

    const logs = this.telemetry?.logs;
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
