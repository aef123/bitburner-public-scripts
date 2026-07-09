import { NS, NetscriptPort } from "../../NetScriptDefinitions";
import { ILogger, LogLevel, Logger, NOOP_METRICS, NOOP_TRACES, NullLogger } from "shared/logger";
import { PortType } from "shared/PortType";

type RemoteLogMessage = {
    level: LogLevel;
    message: string;
};

export class RemoteLogger implements ILogger {
    private ns: NS;
    private port: NetscriptPort;
    private level: LogLevel;
    private context: string;
    private logger: ILogger;
    // Port-based logging only — metrics/traces go through OtlpLogger instead.
    readonly metrics = NOOP_METRICS;
    readonly traces = NOOP_TRACES;

    static CreateLogger(ns: NS, level: LogLevel, logToTerminal: boolean, context: string = ""): RemoteLogger
    {
        let remoteLogger = new RemoteLogger(ns, PortType.GLOBAL_LOGGER, level, context);
        let localLogger = new Logger(ns, level, logToTerminal);
        remoteLogger.attachLocalLogger(localLogger);
        return remoteLogger;
    }
    
    constructor(ns: NS, portType: PortType, level: LogLevel = LogLevel.ERROR, context: string = "")
    {
        this.logger = new NullLogger();
        this.ns = ns;
        this.level = level
        this.context = context;        
        this.port = this.ns.getPortHandle(portType);
    }

    attachLocalLogger(logger: ILogger)
    {
        this.logger = logger ?? new NullLogger();
    }

    clearLocalLogger()
    {
        this.logger = new NullLogger();
    }

    log(message: string, level: LogLevel = LogLevel.INFO): boolean
    {
        if (level <= this.level)
        {
            this.logger.log(message, level);
        }

        if (level === LogLevel.GLOBAL)
        {
            let remoteMessage: RemoteLogMessage = {
                level: level,
                message: `[${this.context}] - ${message}`
            };
            
            return this.port.tryWrite(JSON.stringify(remoteMessage));              
        } else {
            return false;
        }
    }
};
export class RemoteLogReader
{
    private ns: NS;
    private port: NetscriptPort;
    private logger: ILogger;
    
    constructor(ns: NS, portType: PortType, logger: ILogger)
    {        
        this.ns = ns;
        this.port = this.ns.getPortHandle(portType);
        this.logger = logger ?? new Logger(this.ns, LogLevel.INFO);
    }

    drainLogs(): boolean
    {
        let count = 0;
        let portData = this.port.read() as string;
        while (portData != "NULL PORT DATA" && count++ < 30) 
        {
            let message: RemoteLogMessage = JSON.parse(portData);
            this.logger.log(message.message, message.level);
            portData = this.port.read() as string;
        }

        return !this.port.empty();
    }
}