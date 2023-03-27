import { NS } from "../../NetScriptDefinitions";
import { ILogger } from "shared/logger";

export class ScriptRunner {
    private logger: ILogger;
    private ns: NS;
    private script: string;

    constructor(ns: NS, script: string, logger: ILogger)
    {
        if (ns === undefined || ns === null) { throw "ns can't be empty"; }
        if (script === undefined || script === null || script.length === 0) { throw "script can't be empty"; }
        if (logger === undefined || logger === null) { throw "logger can't be empty."; }

        this.logger = logger;
        this.ns = ns;
        this.script = script;
    }

    run(threads: number, args: string[]): number
    {
        if (threads < 1) { throw "threads must be at least 1"; }

        let serverName = this.ns.getHostname();
        let ramRequired = this.ns.getScriptRam(this.script) * threads;
        if (ramRequired > this.getServerAvailableRam(serverName)) { return -1; }

        return this.ns.run(this.script, threads, ...args);
    }

    async runAndWait(threads: number, args: string[]): Promise<boolean>
    {
        let pid = this.run(threads, args);
        if (pid <= 0){
            return false;
        }

        while (this.ns.isRunning(pid)) {
            await this.ns.sleep(1000);
        }

        return true;
    }

    private getServerAvailableRam(host: string): number {
        return (this.ns.getServerMaxRam(host) - this.ns.getServerUsedRam(host));
    }
}