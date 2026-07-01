import { NS, NetscriptPort } from "../../NetScriptDefinitions";

export enum LogLevel {
    ERROR = 0,
    WARNING = 1,
    INFO = 2,
    VERBOSE = 3,
    DEBUG = 4,
    GLOBAL = 100
}

export interface ILogger {    
    log(message: string, level: LogLevel): boolean;
}

export class NullLogger implements ILogger 
{
    constructor()
    {        
    }

    log(message: string, level: LogLevel = LogLevel.INFO): boolean 
    {
        return true;
    }
}

export class TelemetryLogger implements ILogger {
    private ns: NS;

    constructor(ns: NS) {
        this.ns = ns;     
    }    

    log(message: string, level: LogLevel = LogLevel.INFO): boolean 
    {
        switch (level){
            case LogLevel.ERROR:
                this.ns.telemetry.logs.error(message);
                break;
            case LogLevel.WARNING:
                this.ns.telemetry.logs.warn(message);
                break;
            case LogLevel.INFO:
                this.ns.telemetry.logs.info(message);
                break;                
            case LogLevel.VERBOSE:
                this.ns.telemetry.logs.debug(message);
                break;
            case LogLevel.DEBUG:
                this.ns.telemetry.logs.debug(message);
                break;
            case LogLevel.GLOBAL:
                this.ns.telemetry.logs.info(message);
                break;
            default:
                this.ns.telemetry.logs.debug(`Invalid log level: ${level}`);
                return false;
        }

        return true;
    }
}

export class Logger implements ILogger {
    private ns: NS;
    private level: LogLevel;
    private logToTerminal: boolean;
    private logCount: number;

    constructor(ns: NS, level: LogLevel = LogLevel.ERROR, logToTerminal: boolean = false) {
        this.ns = ns;
        this.level = level;  
        this.logToTerminal = logToTerminal;
        this.logCount = 0;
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