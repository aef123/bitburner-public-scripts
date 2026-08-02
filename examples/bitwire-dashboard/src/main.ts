/**
 * main.ts — a live Bitburner dashboard, driven from Node over BitWire.
 *
 * THE ONE THING TO UNDERSTAND: the game dials you. Browsers cannot listen on a port, so the
 * in-game script (`remoteApi/remote-api.js`) is the WebSocket *client* and this program is the
 * *server*. There is no `connect()` anywhere below, and there is no reconnect loop — you bind a
 * port and wait, and when the game goes away you wait again. The backoff lives in the game script.
 *
 * Everything here is sequenced to teach that, in the order you hit it:
 *
 *   1. bind and wait                     BitWire.listen()
 *   2. one game per listener, any number of times   onGame()
 *   3. ordinary typed calls              await game.ns.getPlayer()
 *   4. a feature you may not own         singularity.*, and what the refusal looks like
 *   5. a live subscription               game.every(), which is the whole point of the protocol
 *   6. shut down without leaking         SIGINT -> close the sub, close the listener
 *
 *   npm start
 *   BB_TOKEN=<token> npm start
 *   npm start -- --token <token> --port 12526 --interval 1000
 *
 * Get the token by running `remoteApi/remote-api.js` in the game once. It mints the token, writes
 * it to `home:remote-api.token.txt`, and prints it to the terminal exactly once. The token itself
 * never crosses the wire — only an HMAC of a per-connection nonce does.
 */
import {
  BitWire,
  BitWireRemoteError,
  Code,
  type Game,
  type KeyedSubscription,
} from "bitburner-bitwire-client";

import {
  formatGb,
  formatMoney,
  renderDashboard,
  SNAPSHOT_SPEC,
  type Snapshot,
} from "./dashboard.js";

/** Default peer port. 12526, NOT 12525 — filesync owns 12525 and the two would fight. */
const DEFAULT_PORT = 12526;
const DEFAULT_INTERVAL_MS = 1000;

interface Options {
  token: string;
  port: number;
  intervalMs: number;
}

function parseOptions(argv: string[]): Options {
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };

  const token = flag("token") ?? process.env.BB_TOKEN ?? "";
  if (token.length === 0) {
    console.error(
      "No token. Run `remoteApi/remote-api.js` in the game, copy the token it prints, then:\n" +
        "  BB_TOKEN=<token> npm start        (or: npm start -- --token <token>)",
    );
    process.exit(1);
  }

  const port = Number(flag("port") ?? DEFAULT_PORT);
  const intervalMs = Number(flag("interval") ?? DEFAULT_INTERVAL_MS);
  if (!Number.isFinite(port) || !Number.isFinite(intervalMs)) {
    console.error("--port and --interval must be numbers");
    process.exit(1);
  }
  return { token, port, intervalMs };
}

/**
 * Step 3 and 4: a handful of one-shot calls, printed once per connection.
 *
 * `game.ns.*` is the real ns API with real types and real overloads — `getPlayer()` returns a
 * typed `Player`, not `unknown`. Each call is one JSON-RPC round trip.
 */
async function printSnapshot(game: Game): Promise<void> {
  const player = await game.ns.getPlayer();
  const home = await game.ns.getServer("home");

  console.log(`  BitNode      ${game.bitnode}`);
  console.log(`  Hacking      ${player.skills.hacking}`);
  console.log(`  Money        ${formatMoney(player.money)}`);
  console.log(`  Home RAM     ${formatGb(home.maxRam)} (${formatGb(home.ramUsed)} used)`);

  // Infinity survives the round trip. `JSON.stringify(Infinity)` is `null`, so the game encodes it
  // as {"$n":"Infinity"} and the SDK's reviver turns it back into a real Infinity. Worth seeing
  // once, because a client that does not do this silently corrupts every maxed-out cost.
  const cost = await game.ns.hacknet.getLevelUpgradeCost(0, 1000);
  console.log(`  Hacknet cost ${cost === Infinity ? "Infinity (correctly revived)" : formatMoney(cost)}`);

  // BitWire grants access to `ns` — it does NOT unlock game content. Without Source-File 4 the
  // singularity namespace throws in-game, and that throw comes back as a -32000 carrying the
  // game's own message. Handling it is the difference between a tool that degrades and one that
  // dies on someone else's save.
  try {
    const augs = await game.ns.singularity.getOwnedAugmentations(true);
    console.log(`  Augments     ${augs.length} owned or queued`);
  } catch (error) {
    if (error instanceof BitWireRemoteError && error.code === Code.NS_THREW) {
      console.log("  Augments     unavailable (singularity needs Source-File 4)");
    } else {
      throw error;
    }
  }
}

/**
 * Step 5: the subscription. This is what the protocol exists for.
 *
 * Each value in the spec is a lambda handed a *recording* `ns`. It runs once, locally, capturing
 * the single call it makes — nothing is sent. That captured path and its arguments are what the
 * game replays on its own timer, so the tick is typed by the lambda's own return type and you
 * never hand-write a call spec.
 */
async function startDashboard(game: Game, intervalMs: number): Promise<KeyedSubscription<Snapshot>> {
  const dash = await game.every(
    intervalMs,
    SNAPSHOT_SPEC,
    // dedupe: the game suppresses a tick whose values are byte-identical to the last one. Free,
    // and it turns an idle game from a frame per second into silence.
    { dedupe: true },
  );

  // The interval you asked for is CLAMPED UP to the server's minIntervalMs, not rejected. Read it
  // back rather than assuming, or your own rate math is wrong from the first tick.
  if (dash.intervalMs !== intervalMs) {
    console.log(`  (interval clamped from ${intervalMs}ms to ${dash.intervalMs}ms by the game)`);
  }

  dash.on("tick", (tick) => {
    // Ticks are fault-isolated per entry: one failing call lands in `errors` under its own key and
    // the rest of the tick is still good. Do not throw the whole frame away.
    for (const [key, error] of Object.entries(tick.errors)) {
      console.error(`tick: ${key} failed — ${error?.message ?? "unknown"}`);
    }
    renderDashboard(tick.values, dash.intervalMs, tick.gap);
  });

  dash.on("closed", ({ reason }) => {
    if (reason === "connection") console.log("\nGame disconnected. Still listening…");
  });

  return dash;
}

async function main(): Promise<void> {
  const { token, port, intervalMs } = parseOptions(process.argv.slice(2));

  // Step 1: bind and wait. Binds 127.0.0.1 by default — this hands out the game's entire ns API,
  // so it has no business on the LAN.
  const bitwire = await BitWire.listen({ port, token, clientName: "bitwire-dashboard" });
  console.log(`Listening on ws://127.0.0.1:${bitwire.port}`);
  console.log("Waiting for the game. In Bitburner: run remoteApi/remote-api.js\n");

  let dash: KeyedSubscription<Snapshot> | null = null;

  // Step 2: onGame fires for EVERY game that completes a handshake — including reconnections after
  // the game restarts, the script is killed and rerun, or a save is imported. That is the whole
  // reconnect story on this side: re-establish per-session state here and nothing else.
  bitwire.onGame((game) => {
    void (async () => {
      const { host, script, pid, ram, protocol } = game.info;
      console.log(`Connected: ${script} (pid ${pid}) on ${host}`);
      console.log(`  protocol ${protocol}, ${ram.allocatedGb}GB allocated of ${ram.capGb}GB cap`);

      try {
        await printSnapshot(game);
        console.log("");
        dash = await startDashboard(game, intervalMs);
      } catch (error) {
        // A game that vanishes mid-setup is ordinary, not exceptional. Report and keep listening.
        console.error(`Setup failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  });

  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    void (async () => {
      console.log("\nShutting down…");
      // Close the subscription before the listener so the game stops its timer instead of ticking
      // into a socket that is already gone.
      try {
        await dash?.close();
      } catch {
        // The socket may already be down; there is nothing left to cancel.
      }
      await bitwire.close();
      process.exit(0);
    })();
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
