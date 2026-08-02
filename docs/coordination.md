# Coordination between scripts

`shared/PortType.ts` · `shared/MutexLock.ts` · `shared/controller/ExecutionController.ts` · `shared/scriptRunner.ts`

Bitburner scripts are isolated processes with no shared memory. Netscript ports are the only
channel between them, and they are raw: numbered 1–20, globally visible, with no ownership and no
locking. These four files turn that into something you can build on.

## PortType — stop scripts fighting over port numbers

```ts
export enum PortType {
  GLOBAL_LOGGER = 1,
  CONTROLLER = 2,
  CONTROLLER_MUTEX = 3,
  REMOTE_API_REPLY = 4,
}
```

That is the whole file, and it earns its place. Ports are global state with no registry — two
scripts written months apart both reaching for "port 3" is a bug that shows up as data corruption
in the one that reads second, and it does not announce itself.

**Add an entry here before using a port anywhere.** The cost of the discipline is one line; the
cost of skipping it is a debugging session that starts with the wrong hypothesis.

There are 20 ports. `REMOTE_API_REPLY` is claimed by [BitWire](bitwire-game-api.md) for detached
worker replies.

## MutexLock — one script at a time

```ts
import { MutexLock } from "shared/MutexLock";

const mutex = new MutexLock(ns, PortType.CONTROLLER_MUTEX, log);
await mutex.enterMutexAsync();
try {
  // …exclusive work…
} finally {
  mutex.exitMutex();
}
```

Each instance generates a UUID at construction and writes it to the port to claim the lock;
`hasMutex()` is a `peek()` compared against that UUID. `enterMutexAsync` waits until the port is
free, so it must be awaited.

**Always release in a `finally`.** A throw between acquire and release leaves the UUID sitting on
the port, and every future waiter blocks forever on a lock held by a script that no longer exists.
There is no timeout and no owner-liveness check — this is a cooperative lock, not a robust one. If
you deadlock, `ns.clearPort(n)` is the recovery.

The constructor rejects port numbers outside 1–20.

## ExecutionController — runtime feature flags

A bitfield on `PortType.CONTROLLER`, guarded by a `MutexLock` on `PortType.CONTROLLER_MUTEX`, that
any script on any server can read or write. Its purpose is turning behaviour off in a
long-running script without killing it.

```ts
import { ExecutionController, OperationType } from "shared/controller/ExecutionController";

const controller = new ExecutionController(ns, log);
if (await controller.ReadOperationFlag(OperationType.HACKNET_SPEND_DISABLED)) {
  return;   // someone paused Hacknet spending
}
```

Flags are powers of two so they pack into one number:

| Flag | Meaning |
|---|---|
| `HACKNET_SPEND_DISABLED` | Stop buying/upgrading Hacknet nodes |
| `GANG_EQUIP_DISABLED` | Stop buying gang equipment |
| `GANG_AUG_DISABLED` | Stop buying gang augmentations |
| `HACKNET_SPEND_HASH_ON_MONEY` | Spend hashes on money rather than banking them |
| `SKIP_EVEN` / `SKIP_ODD` | Generic alternation, for splitting work between two runs |

Set them interactively:

```
run shared/controller/ExecutionController.js
```

That prompts for a flag and a value, applies it, then prints the state of every flag. Add new ones
to the `OperationType` enum — pick the next unused bit.

`ExecutionController.ResetController(ns)` clears both ports. That is also the escape hatch if the
mutex is stuck.

**The flag is advisory.** It does nothing unless the script that owns the behaviour checks it. A
new flag means an edit in two places: the enum here, and the `if` in the script that respects it.

## ScriptRunner — run a script, optionally wait for it

```ts
import { ScriptRunner } from "shared/scriptRunner";

const runner = new ScriptRunner(ns, "hgw-worker.js", log);

const pid = runner.run(64, ["n00dles"]);           // -1 if it won't fit
const ok = await runner.runAndWait(1, ["--once"]); // false if it never started
```

`run` checks that `getScriptRam(script) × threads` fits in the current host's free RAM and returns
`-1` rather than letting `ns.run` fail. `runAndWait` polls `isRunning` every second until the pid
goes away.

Two things to know. It always runs on the **current host** — there is no `exec`-to-elsewhere here.
And `runAndWait` polls on `ns.sleep`, which makes it unsafe inside a UI script; see
[ui-toolkit.md](ui-toolkit.md) for why.

## See also

- [logging.md](logging.md) — `RemoteLogger` writes to `PortType.GLOBAL_LOGGER`
- [bitwire-game-api.md](bitwire-game-api.md) — a very different answer to "talk to my scripts"
