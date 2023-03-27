import { PortType } from "shared/PortType";
import { NS, NetscriptPort } from "../../../NetScriptDefinitions";
import { Logger, LogLevel, ILogger, NullLogger } from "shared/logger";
import { MutexLock } from "shared/MutexLock";

export async function main(ns: NS): Promise<void>
{
    let logger: ILogger = new Logger(ns, LogLevel.INFO, true);
    await ExecutionController.ExecuteInteractiveMode(ns, logger);
}

export enum OperationType {
    HACKNET_SPEND_DISABLED = 0b1,
    GANG_EQUIP_DISABLED = 0b10,
    GANG_AUG_DISABLED = 0b100,
    HACKNET_SPEND_HASH_ON_MONEY = 0b1000,
    SKIP_EVEN = 0b10000,
    SKIP_ODD = 0b100000
}

export class ExecutionController {
    private ns: NS;
    private port: NetscriptPort;
    private logger: ILogger;
    private mutex: MutexLock;

    constructor(ns: NS, logger: ILogger) {
        this.ns = ns;
        this.logger = logger ?? new Logger(this.ns, LogLevel.WARNING);
        this.port = ns.getPortHandle(PortType.CONTROLLER);
        this.mutex = new MutexLock(this.ns, PortType.CONTROLLER_MUTEX, this.logger);
    }

    static ResetController(ns: NS): void {
        ns.clearPort(PortType.CONTROLLER);
        ns.clearPort(PortType.CONTROLLER_MUTEX);
    }

    static async ExecuteInteractiveMode(ns: NS, logger: ILogger) {
        let log: ILogger = logger ?? new NullLogger();
        let controller: ExecutionController = new ExecutionController(ns, log);

        let opType: OperationType = await ExecutionController.promptOperationType(ns);
        let value: boolean = await this.promptValueToSet(ns);

        if (value === true) {
            await controller.SetOperationFlag(opType);
        } else {
            await controller.ClearOperationFlag(opType);
        }

        for (let op of ExecutionController.getOperations())
        {
            let isSet = await controller.ReadOperationFlag(ExecutionController.getOperationFromString(op));
            logger.log(`${op}: ${isSet}`, LogLevel.INFO);
        }
    }

    private static async promptOperationType(ns: NS): Promise<OperationType> {
        let flagString: string = await ns.prompt("Select the flag to set", { type: "select", choices: ExecutionController.getOperations() }) as string;
        return ExecutionController.getOperationFromString(flagString);
    }

    private static async promptValueToSet(ns: NS): Promise<boolean> {
        return await ns.prompt("Would you like to set it to true?", { type: "boolean" }) as boolean;
    }

    async SetOperationFlag(operation: OperationType): Promise<boolean> {
        await this.mutex.enterMutexAsync();
        try {
            let flags: number = this.readPort();
            flags = flags | operation;
            this.writePort(flags);
            return true;
        }
        catch (e: any) {
            this.logger.log(JSON.stringify(e), LogLevel.ERROR);
            return false;
        }
        finally {
            this.mutex.exitMutex();
        }
    }

    async ClearOperationFlag(operation: OperationType): Promise<boolean> {
        await this.mutex.enterMutexAsync();
        try {
            let flags: number = this.readPort();
            flags = flags ^ operation;
            this.writePort(flags);
            return true;
        }
        catch (e: any) {
            this.logger.log(JSON.stringify(e), LogLevel.ERROR);
            return false;
        }
        finally {
            this.mutex.exitMutex();
        }
    }

    async ReadOperationFlag(operation: OperationType): Promise<boolean> {
        await this.mutex.enterMutexAsync();
        try {
            let flags: number = this.readPort();
            return (flags & operation) === operation;
        }
        catch (e: any) {
            this.logger.log(JSON.stringify(e), LogLevel.ERROR);
            return false;
        }
        finally {
            this.mutex.exitMutex();
        }
    }

    private readPort(): number {
        let portData = this.port.peek();
        return Number.isSafeInteger(portData) ? (portData as number) : 0;
    }

    private writePort(value: number): void {
        this.port.clear();
        this.port.write(value);
    }

    private static getOperations(): string[] {
        return Object.keys(OperationType).filter((v) => isNaN(Number(v)));
    }

    private static getOperationFromString(op: string): OperationType {
        return OperationType[op as keyof typeof OperationType];
    }
}