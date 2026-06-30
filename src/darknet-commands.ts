import { NS } from "../NetScriptDefinitions";

/**
 * Manual runner for the darknet API (`ns.dnet.*`). Call it with a command name
 * followed by that command's parameters:
 *
 *   run darknet-commands.js                      list all commands
 *   run darknet-commands.js openCache foo.cache  open a cache file
 *   run darknet-commands.js probe                list connected darknet servers
 *   run darknet-commands.js authenticate darkweb hunter2 500
 *   run darknet-commands.js memoryReallocation darkweb
 *
 * Thread-scaling commands (authenticate, heartbleed, memoryReallocation,
 * induceServerMigration, promoteStock, phishingAttack) use the script's thread
 * count, so run them with `-t N`, e.g. `run darknet-commands.js -t 50 heartbleed darkweb`.
 *
 * The result (including async ones) is printed to the terminal. Because this
 * references every dnet function, its static RAM is ~26 GB (setStasisLink alone
 * is 12 GB) — trim the COMMANDS map if you need it lighter.
 *
 * Signatures verified against NetScriptDefinitions.d.ts (the `Darknet` interface).
 */

type Args = (string | number | boolean)[];

// --- arg coercion helpers (ns.args come in as primitives) ---
const str = (v: unknown): string => String(v);
const optStr = (a: Args, i: number): string | undefined => (a[i] === undefined ? undefined : String(a[i]));
const optNum = (a: Args, i: number): number | undefined => (a[i] === undefined ? undefined : Number(a[i]));
const bool = (v: unknown): boolean => v === true || v === "true" || v === 1 || v === "1";
const optBool = (a: Args, i: number): boolean | undefined => (a[i] === undefined ? undefined : bool(a[i]));

interface Command {
  usage: string;
  desc: string;
  run: (ns: NS, a: Args) => unknown;
}

const COMMANDS: Record<string, Command> = {
  authenticate: {
    usage: "<host> <password> [addMsec]",
    desc: "Authenticate a session on a directly-connected darknet server (scales with threads).",
    run: (ns, a) => ns.dnet.authenticate(str(a[0]), str(a[1]), optNum(a, 2)),
  },
  connectToSession: {
    usage: "<host> <password>",
    desc: "Reconnect to a previously-authenticated session at any distance.",
    run: (ns, a) => ns.dnet.connectToSession(str(a[0]), str(a[1])),
  },
  heartbleed: {
    usage: "<host> [peek]",
    desc: "Scrape recent logs from a connected server (scales with threads). peek=true leaves them.",
    run: (ns, a) => ns.dnet.heartbleed(str(a[0]), a[1] === undefined ? undefined : { peek: bool(a[1]) }),
  },
  openCache: {
    usage: "<filename> [suppressToast]",
    desc: "Open a .cache file on the current server to acquire its contents.",
    run: (ns, a) => ns.dnet.openCache(str(a[0]), optBool(a, 1)),
  },
  probe: {
    usage: "[returnByIP]",
    desc: "List darknet servers connected to the current server.",
    run: (ns, a) => ns.dnet.probe(optBool(a, 0)),
  },
  setStasisLink: {
    usage: "[shouldLink=true]",
    desc: "Apply (true) or remove (false) a stasis link on the current server. 12 GB.",
    run: (ns, a) => ns.dnet.setStasisLink(optBool(a, 0)),
  },
  getStasisLinkLimit: {
    usage: "",
    desc: "Maximum number of global stasis links.",
    run: (ns) => ns.dnet.getStasisLinkLimit(),
  },
  getStasisLinkedServers: {
    usage: "[returnByIP]",
    desc: "Servers that currently have a stasis link applied.",
    run: (ns, a) => ns.dnet.getStasisLinkedServers(optBool(a, 0)),
  },
  getServerDetails: {
    usage: "[host]",
    desc: "Darknet-specific details of a server (defaults to current server).",
    run: (ns, a) => ns.dnet.getServerDetails(optStr(a, 0)),
  },
  induceServerMigration: {
    usage: "<host>",
    desc: "Push a connected darknet server toward moving (4 GB, scales with threads + charisma).",
    run: (ns, a) => ns.dnet.induceServerMigration(str(a[0])),
  },
  unleashStormSeed: {
    usage: "",
    desc: "Execute STORM_SEED.exe if present on the current server. DANGEROUS.",
    run: (ns) => ns.dnet.unleashStormSeed(),
  },
  isDarknetServer: {
    usage: "[host]",
    desc: "Whether a server is a darknet server (defaults to current server).",
    run: (ns, a) => ns.dnet.isDarknetServer(optStr(a, 0)),
  },
  memoryReallocation: {
    usage: "[host]",
    desc: "Free RAM blocked by the owner on a connected, authenticated server (scales w/ threads + cha).",
    run: (ns, a) => ns.dnet.memoryReallocation(optStr(a, 0)),
  },
  getBlockedRam: {
    usage: "[host]",
    desc: "Amount of RAM currently blocked by the server owner.",
    run: (ns, a) => ns.dnet.getBlockedRam(optStr(a, 0)),
  },
  getDepth: {
    usage: "[host]",
    desc: "Server's depth into the darknet (-1 if offline / not a darknet server).",
    run: (ns, a) => ns.dnet.getDepth(optStr(a, 0)),
  },
  promoteStock: {
    usage: "<symbol>",
    desc: "Spread propaganda to increase a stock's volatility (scales with threads + charisma).",
    run: (ns, a) => ns.dnet.promoteStock(str(a[0])),
  },
  phishingAttack: {
    usage: "",
    desc: "Phish for money (run from a darknet server; also builds charisma).",
    run: (ns) => ns.dnet.phishingAttack(),
  },
  getDarknetInstability: {
    usage: "",
    desc: "Current darknet instability caused by excessive backdooring.",
    run: (ns) => ns.dnet.getDarknetInstability(),
  },
  nextMutation: {
    usage: "",
    desc: "Sleep until the next mutation of the darknet network.",
    run: (ns) => ns.dnet.nextMutation(),
  },
  getServerRequiredCharismaLevel: {
    usage: "<host>",
    desc: "Charisma level required to heartbleed a server.",
    run: (ns, a) => ns.dnet.getServerRequiredCharismaLevel(str(a[0])),
  },
  labreport: {
    usage: "",
    desc: "Not all who wander are lost.",
    run: (ns) => ns.dnet.labreport(),
  },
  labradar: {
    usage: "",
    desc: "There is more than meets the eye.",
    run: (ns) => ns.dnet.labradar(),
  },
};

function formatResult(r: unknown): string {
  if (r === undefined) return "(done)";
  if (typeof r === "object" && r !== null) {
    try {
      return JSON.stringify(r, null, 2);
    } catch {
      return String(r);
    }
  }
  return String(r);
}

function helpText(): string {
  const lines: string[] = [
    "Darknet command runner — run darknet-commands.js <command> [args...]",
    "Thread-scaling commands honor `-t N` (e.g. `run darknet-commands.js -t 50 heartbleed darkweb`).",
    "<required>  [optional]",
    "",
  ];
  for (const name of Object.keys(COMMANDS).sort()) {
    const c = COMMANDS[name];
    lines.push(`  ${name} ${c.usage}`.trimEnd());
    lines.push(`      ${c.desc}`);
  }
  return lines.join("\n");
}

export async function main(ns: NS): Promise<void> {
  const argv = ns.args.slice() as Args;
  const cmdName = argv.length > 0 ? String(argv[0]) : "";
  const rest = argv.slice(1);

  if (!cmdName || cmdName === "help" || cmdName === "list") {
    ns.tprint("\n" + helpText());
    return;
  }

  // Exact match, else case-insensitive.
  const key = COMMANDS[cmdName]
    ? cmdName
    : Object.keys(COMMANDS).find((k) => k.toLowerCase() === cmdName.toLowerCase());
  if (!key) {
    ns.tprint(`ERROR: unknown darknet command "${cmdName}".\n\n${helpText()}`);
    return;
  }

  const argList = rest.map((x) => JSON.stringify(x)).join(", ");
  ns.tprint(`Running dnet.${key}(${argList}) ...`);
  try {
    const result = await COMMANDS[key].run(ns, rest);
    ns.tprint(`dnet.${key} => ${formatResult(result)}`);
  } catch (err) {
    ns.tprint(`ERROR: dnet.${key} threw: ${String(err)}`);
  }
}
