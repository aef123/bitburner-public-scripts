# Hacknet: Nodes, Servers, and Hashes

The Hacknet is a passive-income subsystem you buy and upgrade. It comes in two forms depending on
your BitNode/Source-Files: **Hacknet Nodes** (produce money) and **Hacknet Servers** (produce
"hashes" you spend on upgrades, and double as hackable RAM).

Hacknet income is modest — it won't carry progression on its own — but it's fully scriptable, has
a clean ROI math, and is a good first automation target. The same `ns.hacknet.*` API drives both
forms; which one you have is determined by the game state.

## Buying and upgrading

You buy nodes and then pour money into three (Nodes) or four (Servers) upgrade tracks. Each track
has its own cost curve that rises with level.

| Action | Function | RAM |
| --- | --- | --- |
| Count owned nodes | `ns.hacknet.numNodes()` | 0.5 |
| Max purchasable | `ns.hacknet.maxNumNodes()` | 0.5 |
| Buy a new node | `ns.hacknet.purchaseNode()` → index | 0.5 |
| Cost of next node | `ns.hacknet.getPurchaseNodeCost()` | 0.5 |
| Per-node stats | `ns.hacknet.getNodeStats(i)` | 0.5 |
| Upgrade level / RAM / cores / cache | `ns.hacknet.upgradeLevel/upgradeRam/upgradeCore/upgradeCache(i, n)` | 0.5 |
| Upgrade cost queries | `ns.hacknet.getLevelUpgradeCost/getRamUpgradeCost/getCoreUpgradeCost/getCacheUpgradeCost(i, n)` | 0.5 |

The whole `ns.hacknet` namespace is 0.5 GB per function — cheap. `getNodeStats(i)` returns a
`NodeStats` object: `{ name, level, ram, ramUsed?, cores, cache?, hashCapacity?, production,
timeOnline, totalProduction }`. `cache`/`hashCapacity` are only present for Hacknet **Servers**.

## ROI-driven upgrade loop

The standard automation: repeatedly find the **cheapest** available upgrade across all nodes
(including buying a brand-new node) whose cost is below some fraction of your money / payback
threshold, buy it, repeat. A simple, effective version:

```ts
// buy the single cheapest upgrade if we can afford it; caller loops with a sleep
function buyCheapest(ns: NS, budgetFraction = 0.1): boolean {
  const money = ns.getServerMoneyAvailable("home") * budgetFraction;
  let best: { cost: number; act: () => void } | null = null;
  const consider = (cost: number, act: () => void) => {
    if (cost <= money && (!best || cost < best.cost)) best = { cost, act };
  };
  consider(ns.hacknet.getPurchaseNodeCost(), () => ns.hacknet.purchaseNode());
  for (let i = 0; i < ns.hacknet.numNodes(); i++) {
    consider(ns.hacknet.getLevelUpgradeCost(i, 1), () => ns.hacknet.upgradeLevel(i, 1));
    consider(ns.hacknet.getRamUpgradeCost(i, 1),   () => ns.hacknet.upgradeRam(i, 1));
    consider(ns.hacknet.getCoreUpgradeCost(i, 1),  () => ns.hacknet.upgradeCore(i, 1));
  }
  if (best) { best.act(); return true; }
  return false;
}
```

For true ROI (payback time = cost ÷ marginal production gain), use the **Formulas API** (0 GB):
`ns.formulas.hacknetNodes.*` and `ns.formulas.hacknetServers.*` predict production and upgrade
costs for hypothetical levels, so you can pick the upgrade with the best \$-per-\$ return instead
of just the cheapest.

## Hashes (Hacknet Servers only)

Hacknet Servers produce **hashes** instead of paying money directly. You spend hashes on upgrades
from a shop:

| Function | Purpose |
| --- | --- |
| `ns.hacknet.numHashes()` / `hashCapacity()` | Current hashes / storage cap (hashes are lost if you overflow the cap) |
| `ns.hacknet.hashCost(upgName, count?)` | Hash price of an upgrade |
| `ns.hacknet.spendHashes(upgName, target?, count?)` | Redeem hashes |
| `ns.hacknet.getHashUpgrades()` | List available hash upgrades |

Common hash spends: "Sell for Money", "Reduce Minimum Security" / "Increase Maximum Money" on a
target server (synergizes with your HGW loop — see [hacking.md](hacking.md)), boosting study/gym,
corporation research, and buying coding-contract solutions. Because hashes cap out, a script
should **drain hashes before they overflow** — typically auto-selling for money or auto-applying
a chosen upgrade whenever `numHashes()` nears `hashCapacity()`.

Hacknet Servers also have `maxRam` and can run scripts like any rooted server, so they double as
hacking infrastructure.

## Source of truth

- `src/Hacknet/` — node/server definitions, production formulas, upgrade cost curves, hash shop.
- `src/Hacknet/data/Constants.ts` — base costs and multipliers.
- `NetScriptDefinitions.d.ts` — `Hacknet` interface, `NodeStats`, `ns.formulas.hacknet*`.
- In-game docs: `src/Documentation/doc/en/basic/hacknet_nodes.md` and
  `advanced/hacknetservers.md`.
