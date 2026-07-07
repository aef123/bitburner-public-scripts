import { NS } from "../../../NetScriptDefinitions";
import { h, uiDelay } from "ui/lib/dom";
import { bar, card, eyebrow, registerPage, stackedBar, statRow } from "ui/lib/overlay";
import { FONT_MONO, TOKENS } from "ui/lib/theme";
import { walkServers } from "shared/serverWalker";

/**
 * Dashboard page (mockup 2B) as an on-demand overlay:
 *   run ui/pages/dashboard.js
 *
 * Read-only widget grid over existing state: money + rate + sparkline,
 * skills, network RAM, active scripts, hacknet, karma/city. Refreshes every
 * 2s; ✕ exits the script. Singularity-free, so it's cheap enough to leave
 * open.
 */

const PANEL_ID = "afaust-ui-page-dashboard";
const SAMPLE_WINDOW_MS = 120_000;

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  const page = registerPage(ns, PANEL_ID, "Dashboard", "▦");
  const samples: { t: number; money: number }[] = [];

  // uiDelay, not ns.sleep — see lib/dom: handler ns calls during ns.sleep
  // kill the script with a concurrency error.
  while (!page.isClosed()) {
    if (!page.isVisible()) {
      await uiDelay(500); // hidden behind a real page — skip the fleet walk
      continue;
    }
    const player = ns.getPlayer();
    const now = performance.now();
    samples.push({ t: now, money: player.money });
    while (samples.length > 2 && samples[0].t < now - SAMPLE_WINDOW_MS) samples.shift();
    const span = (now - samples[0].t) / 1000;
    const rate = span > 1 ? (player.money - samples[0].money) / span : 0;

    // Network RAM + script count across the fleet.
    let used = 0;
    let max = 0;
    let scripts = 0;
    const seen = new Set<string>();
    walkServers(ns, (node) => void seen.add(node.hostname));
    for (const host of ns.cloud.getServerNames()) seen.add(host);
    for (const host of seen) {
      if (!ns.hasRootAccess(host)) continue;
      used += ns.getServerUsedRam(host);
      max += ns.getServerMaxRam(host);
      scripts += ns.ps(host).length;
    }
    const income = ns.getTotalScriptIncome()[0];
    const hacknetNodes = ns.hacknet.numNodes();

    const grid = h(
      "div",
      { style: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: "12px" } },
      // Money
      card(
        null,
        eyebrow("MONEY", TOKENS.goldDim),
        h(
          "div",
          { style: { color: TOKENS.gold, fontFamily: FONT_MONO, fontSize: "22px", fontWeight: 600 } },
          "$" + ns.format.number(player.money),
        ),
        h(
          "div",
          { style: { color: rate >= 0 ? TOKENS.green : TOKENS.red, fontFamily: FONT_MONO, fontSize: "12px" } },
          `${rate >= 0 ? "+" : "-"}$${ns.format.number(Math.abs(rate))}/s`,
        ),
        sparkline(samples.map((s) => s.money)),
      ),
      // Skills
      card(
        null,
        eyebrow("SKILLS"),
        statRow("Hacking", String(player.skills.hacking), TOKENS.cyan),
        statRow("Strength", String(player.skills.strength)),
        statRow("Defense", String(player.skills.defense)),
        statRow("Dexterity", String(player.skills.dexterity)),
        statRow("Agility", String(player.skills.agility)),
        statRow("Charisma", String(player.skills.charisma), TOKENS.pink),
      ),
      // Network RAM
      card(
        null,
        eyebrow("NETWORK RAM"),
        stackedBar([{ frac: max > 0 ? used / max : 0, color: TOKENS.cyan }]),
        h(
          "div",
          { style: { color: TOKENS.textSecondary, fontFamily: FONT_MONO, fontSize: "11px", marginTop: "6px" } },
          `${ns.format.ram(used)} / ${ns.format.ram(max)} (${ns.format.percent(max > 0 ? used / max : 0)})`,
        ),
      ),
      // Scripts
      card(
        null,
        eyebrow("ACTIVE SCRIPTS"),
        statRow("Processes", String(scripts)),
        statRow("Income", `$${ns.format.number(income)}/s`, TOKENS.gold),
        statRow("Exp", `${ns.format.number(ns.getTotalScriptExpGain())}/s`, TOKENS.cyan),
      ),
      // Hacknet
      card(
        null,
        eyebrow("HACKNET"),
        statRow("Nodes", String(hacknetNodes)),
      ),
      // Character
      card(
        null,
        eyebrow("CHARACTER"),
        statRow("City", String(player.city)),
        statRow("HP", `${Math.round(player.hp.current)}/${Math.round(player.hp.max)}`, TOKENS.green),
        h("div", { style: { margin: "4px 0" } }, bar(player.hp.max > 0 ? player.hp.current / player.hp.max : 0, TOKENS.green, 4)),
        statRow("Karma", ns.format.number(player.karma), player.karma < 0 ? TOKENS.violet : TOKENS.textBody),
        statRow("Kills", String(player.numPeopleKilled), TOKENS.red),
      ),
    );

    page.render("read-only overview · refreshes every 2s", grid);
    await uiDelay(2000);
  }
}

/** 1.5px polyline sparkline of the sample window. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sparkline(values: number[]): any {
  if (values.length < 2) return null;
  const w = 240;
  const hgt = 36;
  const min = Math.min(...values);
  const range = Math.max(...values) - min || 1;
  const points = values
    .map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(hgt - ((v - min) / range) * (hgt - 4) - 2).toFixed(1)}`)
    .join(" ");
  return h(
    "svg",
    { width: w, height: hgt, style: { display: "block", marginTop: "8px" } },
    h("polyline", { points, fill: "none", stroke: TOKENS.gold, strokeWidth: 1.5 }),
  );
}
