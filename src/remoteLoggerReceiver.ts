import { ILogger, LogLevel, Logger } from "shared/logger";
import { NS } from "../NetScriptDefinitions";
import { RemoteLogReader } from "shared/remoteLogger";
import { PortType } from "shared/PortType";

export async function main(ns: NS): Promise<void> 
{
    ns.disableLog("sleep");
    ns.ui.openTail();
    let logger: ILogger = new Logger(ns, LogLevel.GLOBAL);
    let receiver: RemoteLogReader = new RemoteLogReader(ns, PortType.GLOBAL_LOGGER, logger);

    while (true)
    {
        receiver.drainLogs();
        await ns.sleep(1000);
    }
}