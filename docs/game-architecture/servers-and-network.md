# Servers & Network: Topology, Rooting, Purchased Servers

Servers are both your **targets** (money to hack) and your **infrastructure** (RAM to run
scripts). Understanding the network and how to gain root access to it is foundational.

## The network is a tree

- Every server has a unique **hostname** (e.g. `n00dles`, `foodnstuff`, `home`). Hostnames are
  the handle every API uses.
- Servers form a randomly-organized **tree** rooted at `home`. Each server's *distance* from home
  is fixed, but the exact routes are reshuffled on augmentation install.
- "Deeper" servers generally have higher stats (more money, higher required hacking level, more
  ports to open).

### Traversing it

There is no "list all servers" call — you **scan recursively** from `home`:

```ts
function crawl(ns: NS): string[] {
  const seen = new Set<string>(["home"]);
  const stack = ["home"];
  while (stack.length) {
    for (const next of ns.scan(stack.pop()!)) {
      if (!seen.has(next)) { seen.add(next); stack.push(next); }
    }
  }
  return [...seen];
}
```

`ns.scan(host)` (0.2 GB) returns the immediate neighbors. This BFS/DFS is the basis of nearly
every "do X to all servers" script. To build a *path* (for `connect`/backdoor), record each
node's parent during the crawl.

## Server properties

`ns.getServer(host)` (2.0 GB) returns the full `Server` object; the cheap `getServer*` accessors
(0.05–0.1 GB) fetch one field at a time — prefer those in hot loops. Key fields:

| Field / accessor | Meaning |
| --- | --- |
| `moneyAvailable` / `moneyMax` (`getServerMoneyAvailable`/`MaxMoney`) | Current and cap money |
| `hackDifficulty` / `minDifficulty` (`getServerSecurityLevel`/`MinSecurityLevel`) | Current / minimum security |
| `requiredHackingSkill` (`getServerRequiredHackingLevel`) | Hacking level needed to hack it |
| `numOpenPortsRequired` (`getServerNumPortsRequired`) | Ports to open before NUKE works |
| `maxRam` / `ramUsed` (`getServerMaxRam`/`getServerUsedRam`) | RAM for running scripts |
| `hasAdminRights` (`hasRootAccess`) | Whether you can run scripts / hack here |
| `serverGrowth` (`getServerGrowth`) | Growth-rate parameter |
| `backdoorInstalled` | Whether a backdoor is installed |

## Gaining root access (rooting)

You can only run scripts on, or hack, a server you have **root** on. Rooting:

1. Open the required number of ports using the programs you own. Each program is one `ns.*` call
   (0.05 GB each), and you must own the corresponding `.exe`:

   | Program | Function | Port |
   | --- | --- | --- |
   | `BruteSSH.exe` | `ns.brutessh(host)` | SSH |
   | `FTPCrack.exe` | `ns.ftpcrack(host)` | FTP |
   | `relaySMTP.exe` | `ns.relaysmtp(host)` | SMTP |
   | `HTTPWorm.exe` | `ns.httpworm(host)` | HTTP |
   | `SQLInject.exe` | `ns.sqlinject(host)` | SQL |

2. Run `ns.nuke(host)` once `numOpenPortsRequired` ports are open → grants root.

```ts
function root(ns: NS, host: string): boolean {
  if (ns.hasRootAccess(host)) return true;
  if (ns.fileExists("BruteSSH.exe", "home")) ns.brutessh(host);
  if (ns.fileExists("FTPCrack.exe", "home")) ns.ftpcrack(host);
  if (ns.fileExists("relaySMTP.exe", "home")) ns.relaysmtp(host);
  if (ns.fileExists("HTTPWorm.exe", "home")) ns.httpworm(host);
  if (ns.fileExists("SQLInject.exe", "home")) ns.sqlinject(host);
  if (ns.getServerNumPortsRequired(host) <= countOpenable(ns)) { ns.nuke(host); return true; }
  return false;
}
```

You buy the port programs from the **darkweb** (needs the TOR router) or create them once your
hacking level is high enough. Backdoors (`ns.singularity.installBackdoor`) are a separate,
Singularity-gated benefit and not required to hack.

## Running scripts on other servers

A rooted server's `maxRam` is free RAM you can use:

1. `ns.scp("worker.js", host)` — copy the script there (0.6 GB).
2. `ns.exec("worker.js", host, threads, ...args)` — launch it remotely (1.3 GB).

Free RAM on a host = `getServerMaxRam(host) - getServerUsedRam(host)`; max threads for a worker =
`floor(freeRam / ns.getScriptRam("worker.js"))`. A "deploy to every rooted server" loop over the
crawl result is the standard way to turn the whole network into a hacking farm.

## Your own infrastructure

- **`home`** — persists across augmentation installs (keeps RAM/core upgrades and its scripts).
  Upgrade its RAM/cores by visiting vendors in the city, or via
  `ns.singularity.upgradeHomeRam/upgradeHomeCores`. Home RAM caps at 2^30 GB
  (`HomeComputerMaxRam`).
- **Purchased servers** — cheaper RAM than upgrading home, but wiped on install. API:
  - `ns.purchaseServer(hostname, ram)` → returns the new hostname (RAM must be a power of two).
  - `ns.getPurchasedServerCost(ram)`, `ns.getPurchasedServerLimit()` (25),
    `ns.getPurchasedServerMaxRam()` (2^20 GB), `ns.getPurchasedServers()`,
    `ns.deleteServer(hostname)`, `ns.upgradePurchasedServer(...)`/`renamePurchasedServer(...)`.
  - Cost basis: ~55,000 \$/GB (`BaseCostFor1GBOfRamServer`). Home RAM basis is ~32,000 \$/GB.

  > **Build note:** the synced `NetScriptDefinitions.d.ts` exposes these as **top-level**
  > `ns.purchaseServer(...)`. The `c:\git\bitburner` source you may read instead organizes them
  > under a `ns.cloud.*` namespace (`cloud.purchaseServer`, `cloud.getServerCost`, limit 25, max
  > 2^20 GB). **Trust the `.d.ts` for the real call shape in this game** — the two have drifted.

## Source of truth

- `src/Server/Server.ts`, `src/Server/AllServers.ts`, `src/Server/ServerHelpers.ts` — server model
  and network.
- `src/Server/data/Constants.ts` — RAM cost basis, server/home RAM caps, purchased-server limits.
- `src/Server/ServerPurchases.ts` — purchasing math.
- `NetScriptDefinitions.d.ts` — the authoritative shape of `purchaseServer`/`scan`/`getServer`.
- In-game doc: `src/Documentation/doc/en/basic/servers.md`, `world.md`, `terminal.md`.
