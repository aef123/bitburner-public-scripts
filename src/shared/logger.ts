import { NS } from "../../NetScriptDefinitions";

export enum LogLevel {
    ERROR = 0,
    WARNING = 1,
    INFO = 2,
    VERBOSE = 3,
    DEBUG = 4,
    GLOBAL = 100
}

/** Key/value dimensions attached to metrics, spans, and span events. */
export type Attributes = Record<string, string | number | boolean>;

/** Metric emission — shaped exactly like ns.telemetry.metrics. */
export interface ILoggerMetrics {
    /** Add to a monotonic counter (creates it on first use). */
    counter(name: string, value?: number, attributes?: Attributes): void;
    /** Add to (or subtract from) an up/down counter. */
    upDownCounter(name: string, value: number, attributes?: Attributes): void;
    /** Set the current value of a gauge. */
    gauge(name: string, value: number, attributes?: Attributes): void;
    /** Record a sample into a histogram. */
    histogram(name: string, value: number, attributes?: Attributes): void;
}

/** Span emission — shaped exactly like ns.telemetry.traces (handle-based). */
export interface ILoggerTraces {
    /** Start a span; returns an opaque handle ("" when tracing is unavailable). */
    startSpan(name: string, options?: { attributes?: Attributes; parent?: string }): string;
    /** End a span, optionally marking it errored / setting final attributes. */
    endSpan(handle: string, options?: { error?: boolean; attributes?: Attributes }): void;
    /** Add a timestamped event to an open span. */
    spanEvent(handle: string, name: string, attributes?: Attributes): void;
    /** Add/update attributes on an open span. */
    setSpanAttributes(handle: string, attributes: Attributes): void;
}

export interface ILogger {
    log(message: string, level: LogLevel): boolean;
    /** Metrics sink (no-op on loggers without a telemetry backend). */
    readonly metrics: ILoggerMetrics;
    /** Trace sink (no-op on loggers without a telemetry backend). */
    readonly traces: ILoggerTraces;
}

/** Shared no-op sinks for loggers without a telemetry backend. */
export const NOOP_METRICS: ILoggerMetrics = {
    counter: () => undefined,
    upDownCounter: () => undefined,
    gauge: () => undefined,
    histogram: () => undefined,
};

export const NOOP_TRACES: ILoggerTraces = {
    startSpan: () => "",
    endSpan: () => undefined,
    spanEvent: () => undefined,
    setSpanAttributes: () => undefined,
};

export class NullLogger implements ILogger
{
    readonly metrics = NOOP_METRICS;
    readonly traces = NOOP_TRACES;

    log(message: string, level: LogLevel = LogLevel.INFO): boolean
    {
        return true;
    }
}

// NOTE: for logs/metrics/traces that ship to an OTLP collector, use OtlpLogger
// from shared/otlpLogger — it rides the engine's built-in ns.telemetry.* API.

export class Logger implements ILogger {
    private ns: NS;
    private level: LogLevel;
    private logToTerminal: boolean;
    readonly metrics = NOOP_METRICS;
    readonly traces = NOOP_TRACES;

    constructor(ns: NS, level: LogLevel = LogLevel.ERROR, logToTerminal: boolean = false) {
        this.ns = ns;
        this.level = level;
        this.logToTerminal = logToTerminal;
    }

    set logLevel(level: LogLevel) {
        this.level = level;
    }

    log(message: string, level: LogLevel = LogLevel.INFO): boolean
    {
        if (level === LogLevel.GLOBAL || level <= this.level)
        {
            let m: string = level === LogLevel.GLOBAL ? message : `[${this.levelName(level)}] ${message}`;
            this.ns.print(m);

            if (this.logToTerminal || level <= LogLevel.WARNING){
                this.ns.tprint(m);
            }
            return true;
        } else {
            return false;
        }
    }

    private levelName(level: LogLevel): string {
        switch (level){
            case LogLevel.ERROR:
                return "ERROR";
            case LogLevel.WARNING:
                return "WARNING";
            case LogLevel.INFO:
                return "INFO";
            case LogLevel.VERBOSE:
                return "VERBOSE";
            case LogLevel.DEBUG:
                return "DEBUG";
            case LogLevel.GLOBAL:
                return "GLOBAL";
            default:
                return "UNKNOWN";
        }
    }
};
