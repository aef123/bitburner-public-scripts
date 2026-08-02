# Walking the network, and HWGW batch math

`shared/serverWalker.ts` · `shared/batchMath.ts`

Two small pure-ish libraries the hacking scripts are built on.

## serverWalker — four shapes of the same walk

The only primitive the game gives you is `ns.scan(host)`, which returns immediate neighbours. The
network is a tree rooted at `home`, so everything else is a breadth-first walk with a visited set.
Rather than have every script re-implement that (and get the visited set subtly wrong), it lives
here in four shapes.

```ts
import { listServers, mapServers, walkServers, findPath } from "shared/serverWalker";
```

**`listServers(ns, root = "home"): string[]`** — every reachable hostname, flat. The one you want
90% of the time.

```ts
for (const host of listServers(ns)) {
  if (ns.hasRootAccess(host)) ns.scp("hgw-worker.js", host);
}
```

**`mapServers(ns, root = "home"): ServerNode[]`** — the same set, but each entry carries where it
sits:

```ts
interface ServerNode {
  hostname: string;
  parent: string | null;   // null for the root
  depth: number;           // hops from root
  path: string[];          // root → this host, inclusive of both ends
}
```

**`walkServers(ns, visit, root = "home"): void`** — run a lambda per node. **Return `false` from
`visit` to prune** — that node's children are skipped entirely. Anything else keeps walking.

```ts
// Never descend past a server you can't root.
walkServers(ns, (node) => {
  if (!ns.hasRootAccess(node.hostname)) return false;
  ns.tprint(`${"  ".repeat(node.depth)}${node.hostname}`);
});
```

**`findPath(ns, target, root = "home"): string[] | null`** — hostnames from root to target,
inclusive, or `null` if unreachable. This is what `goto.js` turns into a chain of `connect`
commands.

### Two things the walk does not cover

**Purchased cloud servers may not appear in a scan.** `ns.cloud.getServerNames()` is a separate
list, and the hacking scripts union the two. If you write something fleet-wide, do the same or you
will quietly skip your own hardware.

**Darknet servers are not in the scan either.** `server-tree.js` filters `darkweb` explicitly; see
`ns.dnet.*` and `darknet-commands.js`.

## batchMath — sizing one HWGW batch

The model behind `batch-manager.js` and `batch-controller.js`.

An HWGW batch is four operations that land in sequence — **h**ack, **w**eaken, **g**row,
**w**eaken — sized so the server ends each cycle exactly where it started: money at max, security
at minimum. Get the thread counts wrong and the server drifts off its prepped state, at which
point every subsequent batch is mis-sized and the whole pipeline degrades.

```ts
import { computeBatchThreads, batchRam, type WorkerRams } from "shared/batchMath";

const threads = computeBatchThreads(ns, "joesguns", 0.25);   // steal ~25%
if (threads === null) return;                                 // not hackable right now

const rams: WorkerRams = {
  hack: ns.getScriptRam("batch-hack.js"),
  grow: ns.getScriptRam("batch-grow.js"),
  weaken: ns.getScriptRam("batch-weaken.js"),
};
const needed = batchRam(threads, rams);
```

`computeBatchThreads` returns `{ hack, weaken1, grow, weaken2, fraction }` — the counts in launch
order plus **the fraction it will actually steal**, which is at or below what you asked for because
hack threads are integral. Use the returned `fraction`, not your requested one, for any downstream
math.

The constants are the game's own:

| Constant | Value | What it is |
|---|---|---|
| `HACK_SEC_PER_THREAD` | 0.002 | Security added per hack thread |
| `GROW_SEC_PER_THREAD` | 0.004 | Security added per grow thread (2× hack) |
| `WEAKEN_SEC_PER_THREAD` | 0.05 | Security removed per weaken thread |
| `GROW_BUFFER` | 1.1 | 10% extra grow/weaken threads to absorb rounding |
| `MIN_HACK_FRACTION` | 0.005 | Below this a host/target pairing is not worth batching |

**Call it against a prepped target.** It uses live `hackAnalyze`/`growthAnalyze` values. On an
unprepped server (high security) per-thread steal is lower, so it *overestimates* hack threads —
which is safe for sizing decisions but wrong for scheduling.

### The RAM constraint on this file

`batchMath` is imported by the per-host controller, which runs on every server in your fleet. It
therefore touches only `ns.hackAnalyze` and `ns.growthAnalyze` — 1.0 GB each, 2.0 GB total.

**Keep it that way.** Bitburner's static RAM analyzer charges a script for everything in its whole
import graph, so adding one `ns.getServer` call here (2.0 GB) raises the cost of every controller on
every host simultaneously. Anything pricier belongs in the manager, which runs once on `home`.

## See also

- [scripts-hacking.md](scripts-hacking.md) — the scripts these libraries drive
- [ui-toolkit.md](ui-toolkit.md) — the same static-analysis quirk, at 25 GB a pop
