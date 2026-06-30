# Darknet (`ns.dnet.*`)

> **Fork-specific.** The darknet is a custom system in this Bitburner build — it does **not** exist
> in upstream Bitburner. Everything here is verified against this build's `src/DarkNet/` source and
> the `Darknet` interface in `NetScriptDefinitions.d.ts`. Treat the synced `.d.ts` as authoritative.

The darknet ("darkweb network") is a hidden, **constantly-shifting** second network layered under the
normal one. It hides password-locked servers full of money, programs, stock keys, and lots of RAM —
but it's unstable and can't be traversed remotely, so working it is a puzzle of cracking passwords and
hopping scripts from server to server.

## Getting in

- Buy **`DarkscapeNavigator.exe`** (terminal `buy` with a TOR router, or a location in Chongqing).
  This unlocks the entire `ns.dnet` API. Without it, `ns.dnet` calls won't work.

## How it differs from the normal network

- **Hidden from `ns.scan`.** Darknet servers don't appear in a normal scan. Use **`ns.dnet.probe()`**
  to list darknet servers directly connected to your *current* server. Probe does **not** work at a
  distance — you discover the net one hop at a time by placing scripts on it.
- **Not a tree.** It has loops, dead-ends, and disconnected islands. Some regions are only reachable
  by **riding a server as it migrates** across an air gap.
- **Unstable.** Each "mutation" (frequent) some servers move, restart (killing their scripts), go
  **offline** (effectively deleted; may later return with a *new* password, cleaned), or new ones
  appear. Calls targeting an offline server return a **default/failed** result instead of throwing.
  `await ns.dnet.nextMutation()` sleeps until the next change.
- **Charisma matters everywhere** — it gates `heartbleed`, and speeds authentication, migration,
  memory reallocation, and stock promotion.

## Access model: sessions, connections, exec/scp

Darknet servers are password-protected. You need a **session** (per-PID) to `scp`/`exec` against one:

- **`await ns.dnet.authenticate(host, password, addMsec?)`** — guess a password on a *directly
  connected* server. Correct → admin rights (like NUKE) **and** a session for the calling script.
  Faster with more threads and higher charisma. Returns a `DarknetResult` (check `.success`).
- **`await ns.dnet.heartbleed(host, {peek?})`** — scrape the server's recent logs for hints/clues
  (and sometimes other servers' passwords). `peek: true` leaves the logs in place. Charisma-gated.
- **`ns.dnet.connectToSession(host, password)`** — sync, cheap, works at **any distance**: get a
  session using a password you already know (e.g. after another script authenticated once).
- **`scp`** to a darknet server works at any distance once you have a session. **`exec`** additionally
  requires the target be **directly connected**, **backdoored**, or **stasis-linked**.

Because passwords survive script death is *not* guaranteed, **persist discovered passwords** (write
to a file) so you can reconnect after a script is killed or a server restarts.

## API summary

| Function | RAM | Notes |
| --- | --- | --- |
| `probe(returnByIP?)` | 0.2 | Darknet servers connected to current server |
| `getServerDetails(host?)` | 0.1 | `modelId`, password hint, `isOnline`, `isConnectedToCurrentServer`, `hasSession` |
| `isDarknetServer(host?)` | 0.1 | Whether a host is a darknet server |
| `getDepth(host?)` | 0.1 | Depth below darkweb (−1 if offline/not darknet) |
| `getServerRequiredCharismaLevel(host)` | 0.1 | Charisma needed to heartbleed it |
| `authenticate(host, pw, addMsec?)` | 0.4 | async — crack password on a connected server |
| `heartbleed(host, opts?)` | 0.6 | async — scrape logs (`{peek, logsToCapture, additionalMsec}`) |
| `connectToSession(host, pw)` | 0.05 | sync — session at any distance with a known password |
| `openCache(filename, suppressToast?)` | 2 | Open a `.cache` file on the current server for loot |
| `phishingAttack()` | 2 | async — money + charisma (run from a darknet server) |
| `memoryReallocation(host?)` | 1 | async — free owner-blocked RAM (repeat to fully clear) |
| `getBlockedRam(host?)` | 0 | RAM blocked by the owner |
| `setStasisLink(shouldLink?)` | 12 | async — lock current server (no move/offline) + remote exec/connect |
| `getStasisLinkLimit()` | 0 | Global stasis-link cap (raised by deep-darknet augs) |
| `getStasisLinkedServers(returnByIP?)` | 0 | Currently stasis-linked servers |
| `induceServerMigration(host)` | 4 | async — charge a connected server to force it to move |
| `promoteStock(sym)` | 2 | async — raise a stock's volatility via propaganda |
| `getDarknetInstability()` | 0 | Instability from excessive backdooring |
| `nextMutation()` | 0 | async — sleep until the next network mutation |
| `unleashStormSeed()` | 0.1 | Run `STORM_SEED.exe` (dangerous) |
| `labreport()` / `labradar()` | 0 | async — cryptic/easter-egg endpoints |

`ns.formulas.dnet.*` (0 GB, needs `Formulas.exe`) predicts authenticate/heartbleed times and RAM
recovered. The repo's **`darknet-commands.js`** wraps every command above as a manual CLI runner —
`run darknet-commands.js <command> [args...]` (≈26 GB because it references them all).

## Loot & utility

- **`.cache` files** → money, exp, programs, or stock keys. Find with `ns.ls(host, ".cache")`, open with
  `openCache`. Clearing a server's blocked RAM (`memoryReallocation`) often leaves caches behind.
- **`phishingAttack`** → recurring money + charisma from any owned darknet server (great use of its RAM).
- **`promoteStock`** → boosts a stock's *volatility* (not its forecast) — amplifies stock-market profit
  on positions you hold; see [stock-market.md](stock-market.md).
- **`setStasisLink`** → stabilize a key server (stops it moving/dying) and enable remote `exec`/connect;
  limited supply.
- **`induceServerMigration`** → force a server to move so you can cross air gaps into deeper regions.

## Pattern: self-replicating probe

The canonical darknet script spreads itself hop-by-hop (you can't traverse remotely):

1. `probe()` the current server's darknet neighbors.
2. For each: `getServerDetails` → if connected & online & no session, `authenticate` (guessing the
   password from `modelId`/hint, using `heartbleed` logs to refine guesses).
3. On success, `scp` the script to it and `exec` with `{preventDuplicates: true}` so it continues from
   there.
4. Meanwhile, on each owned server: `memoryReallocation` to free RAM, `openCache` any `.cache` files,
   and run `phishingAttack` for income.

Key design constraints (from the source): **persist passwords** (scripts get killed), **watch for
restarted neighbors**, and **recover when scripts are wiped** — the net is hostile by design. The
in-game doc ships a full starter script.

## Source of truth

- `c:\git\bitburner\src\DarkNet\` — network generation/movement, server models, effects (auth,
  caches, phishing, ramblock, webstorm, labyrinth), constants.
- `c:\git\bitburner\src\Documentation\doc\en\programming\darknet.md` — the in-game guide + starter script.
- `NetScriptDefinitions.d.ts` — the `Darknet` interface and `DarknetResult`/`CacheResult`/
  `HeartbleedOptions`/`DarknetServerDetails` types.
