import { PortType } from "shared/PortType";
import { NS } from "../NetScriptDefinitions";
import { Logger, ILogger, LogLevel } from "shared/logger";
import { RemoteLogger } from "shared/remoteLogger";
import { ScriptRunner } from "shared/scriptRunner";
import { ExecutionController, OperationType } from "shared/controller/ExecutionController";

export async function main(ns: NS): Promise<void>
{   
    ns.disableLog("ALL");

    let args = ns.flags([
        ["Count", false]
    ]);

    // If count flag passed in we 
    if ((args.Count as boolean) === true)
    {
        await count(ns);        
    } 
    else
    {
        await runExamples(ns);
    }    
}

async function runExamples(ns: NS): Promise<void>
{
    ns.ui.openTail();

    // Create a remote logger
    let logger: ILogger = new RemoteLogger(ns, PortType.GLOBAL_LOGGER, LogLevel.INFO, "allExamples.js");

    // Attach a local logger to the remote logger. This will allow any log messages with a level other than GLOBAL to be written to this script's output.
    (logger as RemoteLogger).attachLocalLogger(new Logger(ns, LogLevel.INFO, false));

    // Launch the RemoteLoggerReceiver script so we can see GLOBAL output of other scripts.
    let remoteReaderScript: ScriptRunner = new ScriptRunner(ns, "remoteLoggerReceiver.js", logger);    

    // Start remoteLoggerReceiver script to see global output
    // Showing example of logging both local and global
    logger.log(`Launching remote logger receiver`, LogLevel.INFO);
    remoteReaderScript.run(1, []);
    logger.log(`This should show up only in the local log`, LogLevel.INFO);
    logger.log(`This should show up in the GLOBAL log`, LogLevel.GLOBAL);
    
    // Show usage of scriptRunner's runAndAwait as well as using the operation flags
    let countingScript: ScriptRunner = new ScriptRunner(ns, "allExamples.js", logger);
    let controller: ExecutionController = new ExecutionController(ns, logger);
    
    logger.log(`Running Counting Script With Full Output. This will only show up if logger is set to VERBOSE or DEBUG`, LogLevel.VERBOSE);
    await countingScript.runAndWait(1, ["--Count"]);

    await controller.SetOperationFlag(OperationType.SKIP_EVEN);
    logger.log(`Should only count Odd`, LogLevel.INFO);
    await countingScript.runAndWait(1, ["--Count"]);

    await controller.SetOperationFlag(OperationType.SKIP_ODD);
    logger.log(`Should not count anything`, LogLevel.INFO);
    await countingScript.runAndWait(1, ["--Count"]);
    
    await controller.ClearOperationFlag(OperationType.SKIP_EVEN);
    logger.log(`Should only conut Even`, LogLevel.INFO);
    await countingScript.runAndWait(1, ["--Count"]);

    await controller.ClearOperationFlag(OperationType.SKIP_ODD);
    logger.log(`Should count all`, LogLevel.INFO);
    await countingScript.runAndWait(1, ["--Count"]);
}

async function count(ns: NS): Promise<void>
{    
    let logger: ILogger = new RemoteLogger(ns, PortType.GLOBAL_LOGGER, LogLevel.INFO, "allExamples.js --Count");
    
    let controller: ExecutionController = new ExecutionController(ns, logger);
    let skipEven: boolean = await controller.ReadOperationFlag(OperationType.SKIP_EVEN);
    let skipOdd: boolean = await controller.ReadOperationFlag(OperationType.SKIP_ODD);

    for (let i = 0; i < 10; i++)
    {
        if (i % 2 === 0 && skipEven === false)
        {
            logger.log(`${i}`, LogLevel.GLOBAL);
        } else if (i % 2 != 0 && skipOdd === false)
        {
            logger.log(`${i}`, LogLevel.GLOBAL);
        } else {
            logger.log (`Skipped`, LogLevel.GLOBAL);
        }
    }
}