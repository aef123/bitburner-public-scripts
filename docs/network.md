# Walking the network

`shared/serverWalker.ts`

`serverWalker` traverses the server network and returns the result in four shapes. It exists so that
no other script has to re-implement the traversal or maintain its own visited set.

The game provides one traversal primitive, `ns.scan(host)`, which returns immediate neighbours. The
network is a tree rooted at `home`, so every other traversal is a breadth-first walk with a visited
set.

```ts
import { listServers, mapServers, walkServers, findPath } from "shared/serverWalker";
```

## listServers

```ts
listServers(ns, root = "home"): string[]
```

Every reachable hostname, flat, with no tree structure attached.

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

Runs `visit` once per node. **Return `false` from `visit` to prune**: that node's children are
skipped entirely. Any other return value continues the walk.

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

Hostnames from root to target, inclusive, or `null` if unreachable. The result can be joined into a
chain of `connect` commands to navigate to the target.

## Two things the walk does not cover

**Purchased cloud servers may not appear in a scan.** `ns.cloud.getServerNames()` is a separate
list. Union the two lists in any fleet-wide script. A walk alone omits purchased hardware and
reports no error.

**Darknet servers are not in the scan either.** They are reached through `ns.dnet.*`. The plain
`darkweb` TOR node is a separate case that is commonly filtered out explicitly.

## A note on RAM

`serverWalker` calls only `ns.scan` (0.2 GB). Keep it that way when extending it.

Bitburner's static RAM analyzer charges a script for everything in its whole import graph, so
adding one `ns.getServer` call (2.0 GB) here would raise the cost of **every** script that walks
the network, including workers deployed at high thread counts on small servers. Do the expensive
per-server reads at the call site, where only the caller pays.

The same analyzer behaviour applies at a much larger scale in UI code. See
[ui-toolkit.md](ui-toolkit.md).

## See also

- [scripts.md](scripts.md): `metric-scraper.js` uses `listServers` for its RAM gauges
- [coordination.md](coordination.md)
