# Bitburner-Scripts

This repository contains some general purpose utility scripts I've built for the game BitBurner. I do not include any of my uses of these scripts, as the fun of BitBurner is building your own game automation. However, it's my hope these utility scripts will be useful to others.

This repository also shows how you can code for BitBurner using an external editor in TypeScript. With full intellisense, automatic build, and automatic push of the files to BitBurner. If you run both the BuildWatcher and the FileSync you can make a change to a source file, and it will automatically be built and pushed to the game every time you save.

While the general build and publish mechanism should work with any version of the game which supports Web Sockets, I can not guarantee these scripts are backwards compatible with older versions of the game. I play exclusively from the bitburner-official repository

## Configuration

### Prerequisite
* Node
* TypeScript
  * npm install typescript
* BitBurner Game
* A good intellisense capable editor for authoring scripts
    * I recommend VS Code

### Setup
The following instructions assume you are using Windows. If you are using other platforms, just look in the batch files (.cmd) for the commands to run. They're both one-liners.

1) From a new command prompt run 'startBuildWatcher.cmd'

This will give errors the first time saying that NetScriptDefinitions could not be found. This is fine. The definitions will be pulled down shortly.

2) From a new command prompt run 'startFileSync.cmd'

Take note of the port it's running on. It should be 12525, unless you've change the prot in filesync.json

3) From within bit-burner, go to Options->Remote API. Enter the port from step 2 and hit connect.

Assuming everything above is set up correctly, the following should happen.

* Remote API Status will go to Online
* NetScriptDefinitions.d.ts will be created in the root of the bitburner-scripts folder
* The scripts in the 'src/' folder will be compiled to .js files in the 'out/' folder
* The scripts in 'out/' will get pushed to the game

You can now run any of the published scripts within the game.

### Imports
Authoring scripts in typescript such that they will be able to provide full intellisense and build capabailities, yet have the resultant .js file able to execute from within BitBurner took me a lot of trial and error. I finally found a model that works consistently.

* Do not include file extensions on your import lines. 
* When referencing NetScriptDefinitions, do so via the path relative to the script which is importing it '../../NetScriptDefinitions.d.ts'
* When referencing any other script on an import, do so with the full path from the root. 

## Libraries

Below are the list of libraries and what they are used for.

### PortType.ts
Constants for defining what Netscript Ports are used for scripts. Enables you to more easily keep track of what ports to use across different scripts without stomping on each other.

### logger.ts

Contains a simple logging library. This provides an easy abstraction for logging within scripts with support for changing the logging level to make your script output either more or less verbose.

I highly recommend that you only pass around the logging library via the ILogger interface. This way you can implement your own customer loggers and have them used from your scripts without needing to reinstrument all your scripts.

### remoteLogger.ts

This contains a logger which writes to a common Netscript Port. It also includes a class that reads the remote logs. If you run 'remoteLoggerReceiver.js', it will start up an instance of RemoteLogReader and continually drain the logs and write them to the output window for the remoteLoggerReceiver script.

The intent of this is that you can have multiple scripts running and emitting logs, but have those logs be centralized into the output for a single script (remoteLoggerReceiver script). As a way to see common information without cluttering up the terminal.

I use this pretty much exclusively to log when one of my scripts purchase something. I was constantly trying to figure out what my money was getting spent on, as I have scripts that automate stuff like purchasing Sleeve augmentations, purchasing and upgrading hacknet servers, upgrading home server, etc. I would have to click through all those scripts to see which one was spending my money.

By logging all purchases via the RemoteLogger, I can now see all spends from all scripts in a single output window.

### MutexLock.ts

Contains a Mutex class to enable you protect resources across scripts. This is used in the ExecutionController to guard against more than one script accesing the shared Netscript Port at the same time. Can be used for any scenario where you only want 1 script to be able to perform a given action at a time.

### ExecutionController.ts

Class which allows you to read/write flags to a Netscript Port which are visibile to all scripts no matter what server they are running on. 

I use them for turning on/off functionality in scripts. For example, if I want to pause any upgrading of my Hacknet servers by my automated script, I block that functionality behind a flag. I can then set the flag as appropriate to have the script either stop or resume making purchases.

If you run 'run shared/controller/ExecutionController.js' it will present you a prompt for which flag to set or unset. Add any new flags you need to the OperationType enum.

### scriptRunner.ts

Class for running scripts, and enables blocking until script execution is complete.