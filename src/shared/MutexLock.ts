import { NS, NetscriptPort } from "../../NetScriptDefinitions";
import { ILogger, NullLogger, LogLevel } from "shared/logger";

export class MutexLock {
    private ns: NS;
    private portNumber: number;
    private port: NetscriptPort;
    private id: string;
    private logger: ILogger;

    constructor(ns: NS, portNumber: number, logger: ILogger) {
        if (portNumber < 1 || portNumber > 20) { throw "portNumber must be between 1 - 20"; }

        this.ns = ns;
        this.portNumber = portNumber;
        this.logger = logger ?? new NullLogger();
        this.port = this.ns.getPortHandle(this.portNumber);
        this.id = this.createUUID();
    }

    private createUUID() {
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
            var r = Math.random() * 16 | 0, v = c == 'x' ? r : (r & 0x3 | 0x8);
            return v.toString(16);
        });
    }

    get empty(): boolean {
        return this.port.empty();
    }

    private hasMutex(): boolean {
        this.logger.log(`MutexLock.hasMutex: Start`, LogLevel.DEBUG);
        return (this.port.peek() as string) === this.id;
    }

    async enterMutexAsync(): Promise<void> {
        this.logger.log(`MutexLock.enterMutexAsync: Start`, LogLevel.DEBUG);
        
        if (this.hasMutex())
        {
            this.logger.log(`MutexLock.enterMutexAsync: Already In Mutex`, LogLevel.DEBUG);
        }

        while (!this.port.tryWrite(this.id)) {
            await this.ns.sleep(500);
        }

        this.logger.log(`MutexLock.enterMutexAsync: Waiting For Lock`, LogLevel.DEBUG);

        while (!this.hasMutex()) {
            await this.ns.sleep(100);
        }

        this.logger.log(`MutexLock.enterMutexAsync: Retrieved Lock`, LogLevel.DEBUG);
    }

    exitMutex(): void {
        this.logger.log(`MutexLock.exitMutex: Start`, LogLevel.DEBUG);
        if (this.hasMutex()) {
            this.logger.log(`MutexLock.enterMutexAsync: Clearing`, LogLevel.DEBUG);
            this.port.read();
        }
    }

}