# Walking the network

`shared/serverWalker.ts`

The only primitive the game gives you is `ns.scan(host)`, which returns immediate neighbours. The
network is a tree rooted at `home`, so everything else is a breadth-first walk with a visited set.
Rather than have every script re-implement that — and get the visited set subtly wrong — it lives
here in four shapes.

```ts
import { listServers, mapServers, walkServers, findPath } from "shared/serverWalker";
```

## listServers

```ts
listServers(ns, root = "home"): string[]
```

Every reachable hostname, flat. The one you want most of the time.

```ts
for (const host of listServers(ns)) {
  if (ns.hasRootAccess(host)) ns.scp("worker.js", host);
}
```

## mapServers

```ts
mapServers(ns, root = "home"): ServerNode[]
```

The same set, but each entry carries where it sits:

```ts
interface ServerNode {
  hostname: string;
  parent: string | null;   // null for the root
  depth: number;           // hops from root
  path: string[];          // root → this host, inclusive of both ends
}
```

## walkServers

```ts
walkServers(ns, visit, root = "home"): void
```

Run a lambda per node. **Return `false` from `visit` to prune** — that node's children are skipped
entirely. Anything else keeps walking.

```ts
// Print the tree, never descending past a server you can't root.
walkServers(ns, (node) => {
  if (!ns.hasRootAccess(node.hostname)) return false;
  ns.tprint(`${"  ".repeat(node.depth)}${node.hostname}`);
});
```

## findPath

```ts
findPath(ns, target, root = "home"): string[] | null
```

Hostnames from root to target, inclusive, or `null` if unreachable. Turn it into a chain of
`connect` commands and you have a "take me there" utility.

## Two things the walk does not cover

**Purchased cloud servers may not appear in a scan.** `ns.cloud.getServerNames()` is a separate
list. If you write anything fleet-wide, union the two or you will quietly skip your own hardware.

**Darknet servers are not in the scan either.** They live behind `ns.dnet.*`, and the plain
`darkweb` TOR node is usually worth filtering out explicitly.

## A note on RAM

`serverWalker` itself only calls `ns.scan` (0.2 GB). Keep it that way if you extend it.

Bitburner's static RAM analyzer charges a script for everything in its whole import graph, so
adding one `ns.getServer` call (2.0 GB) here would raise the cost of **every** script that walks
the network — including workers deployed at high thread counts on small servers. Do the expensive
per-server reads at the call site, where only the caller pays.

The same quirk bites much harder in UI code; see [ui-toolkit.md](ui-toolkit.md).

## See also

- [scripts.md](scripts.md) — `metric-scraper.js` uses `listServers` for its RAM gauges
- [coordination.md](coordination.md)
