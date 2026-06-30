import { NS } from "../NetScriptDefinitions";

// Valid cloud server RAM sizes: powers of 2 from 2 GB to 2^20 GB (1 TB).
const RAM_SIZES = Array.from({ length: 20 }, (_, i) => 2 ** (i + 1));

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  const flags = ns.flags([
    ["prefix", ""], // name prefix; servers are named <prefix>-0, <prefix>-1, ...
    ["count", 0],   // number of servers to purchase
  ]);

  const prefix = flags.prefix as string;
  const count = flags.count as number;

  const serverLimit = ns.cloud.getServerLimit();
  const existingServers = ns.cloud.getServerNames();
  const ramLimit = ns.cloud.getRamLimit();
  const slots = serverLimit - existingServers.length;

  // --- Pricing table (always shown in terminal) ---
  const validSizes = RAM_SIZES.filter((r) => r <= ramLimit);
  const showBulk = count > 0;

  ns.tprint("=== Cloud Server Pricing ===");
  ns.tprint(`Slots: ${existingServers.length}/${serverLimit} used  (${slots} remaining)`);
  ns.tprint("");

  if (showBulk) {
    ns.tprint(`  ${"#".padEnd(4)}${"RAM".padEnd(10)}  ${"Per server".padStart(14)}  ${"Total ×" + count}`);
    ns.tprint("  " + "-".repeat(52));
  } else {
    ns.tprint(`  ${"#".padEnd(4)}${"RAM".padEnd(10)}  ${"Per server".padStart(14)}`);
    ns.tprint("  " + "-".repeat(30));
  }

  for (let i = 0; i < validSizes.length; i++) {
    const r = validSizes[i];
    const cost = ns.cloud.getServerCost(r);
    const numStr = `${i + 1}.`.padEnd(4);
    const ramStr = ns.format.ram(r).padEnd(10);
    const costStr = ("$" + ns.format.number(cost)).padStart(14);
    if (showBulk) {
      const totalStr = ("$" + ns.format.number(cost * count)).padStart(14);
      ns.tprint(`  ${numStr}${ramStr}  ${costStr}  ${totalStr}`);
    } else {
      ns.tprint(`  ${numStr}${ramStr}  ${costStr}`);
    }
  }
  ns.tprint("");

  // --- Guard: need prefix and count to proceed to purchase ---
  if (!prefix || count <= 0) {
    ns.tprint("Usage:");
    ns.tprint("  run buy-cloud-servers.js --prefix <name> --count <n>");
    ns.tprint("");
    ns.tprint("  --prefix  Name prefix (servers named <prefix>-0, <prefix>-1, ...)");
    ns.tprint("  --count   How many servers to purchase");
    ns.tprint("");
    ns.tprint("  Tip: --count alone shows bulk pricing without purchasing.");
    ns.tprint("  Example: run buy-cloud-servers.js --prefix hack --count 5");
    return;
  }

  // --- Prompt: pick RAM size by number ---
  const choices = validSizes.map((r, i) => {
    const cost = ns.cloud.getServerCost(r);
    const totalStr = "$" + ns.format.number(cost * count);
    return `${(i + 1).toString().padStart(2)}. ${ns.format.ram(r).padEnd(10)}  $${ns.format.number(cost)}  (total ${totalStr})`;
  });

  const chosen = await ns.prompt(`Select RAM size (buying ${count}x):`, { type: "select", choices });
  const choiceIdx = choices.indexOf(chosen as string);
  if (choiceIdx === -1) {
    ns.tprint("Cancelled.");
    return;
  }
  const ram = validSizes[choiceIdx];

  // --- Find starting index: scan for highest existing <prefix>-<n> ---
  let startIdx = 0;
  const prefixDash = prefix + "-";
  for (const name of existingServers) {
    if (!name.startsWith(prefixDash)) continue;
    const suffix = name.slice(prefixDash.length);
    const n = parseInt(suffix, 10);
    if (!isNaN(n) && String(n) === suffix) {
      startIdx = Math.max(startIdx, n + 1);
    }
  }

  const toBuy = Math.min(count, slots);
  if (toBuy < count) {
    ns.tprint(`WARNING: Only ${slots} slot(s) remaining — purchasing ${toBuy} instead of ${count}.`);
  }
  if (toBuy === 0) {
    ns.tprint("ERROR: No server slots remaining.");
    return;
  }

  const costPer = ns.cloud.getServerCost(ram);
  const totalCost = costPer * toBuy;
  const money = ns.getPlayer().money;

  // --- Summary in terminal, then confirm ---
  ns.tprint("=== Purchase Summary ===");
  ns.tprint(`  ${toBuy}x ${ns.format.ram(ram)}`);
  ns.tprint(`  Names:           ${prefix}-${startIdx} through ${prefix}-${startIdx + toBuy - 1}`);
  ns.tprint(`  Cost per server: $${ns.format.number(costPer)}`);
  ns.tprint(`  Total cost:      $${ns.format.number(totalCost)}`);
  ns.tprint(`  Your money:      $${ns.format.number(money)}`);
  ns.tprint(`  After purchase:  $${ns.format.number(money - totalCost)}`);
  ns.tprint("");

  if (money < totalCost) {
    ns.tprint(`ERROR: Insufficient funds ($${ns.format.number(totalCost - money)} short).`);
    return;
  }

  const confirmed = await ns.prompt(
    `Buy ${toBuy}x ${ns.format.ram(ram)} servers for $${ns.format.number(totalCost)}?`,
  );
  if (!confirmed) {
    ns.tprint("Purchase cancelled.");
    return;
  }

  // --- Purchase ---
  let purchased = 0;
  for (let i = 0; i < toBuy; i++) {
    const name = `${prefix}-${startIdx + i}`;
    const hostname = ns.cloud.purchaseServer(name, ram);
    if (hostname === "") {
      ns.tprint(`ERROR: purchaseServer failed for "${name}". Stopping at ${purchased} purchased.`);
      break;
    }
    ns.tprint(`  Purchased ${hostname} (${ns.format.ram(ram)})`);
    purchased++;
  }

  ns.tprint("");
  ns.tprint(`Done. Purchased ${purchased}/${toBuy} server(s).`);
}
