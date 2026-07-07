import { NS } from "../../../NetScriptDefinitions";
import { h, uiDelay } from "ui/lib/dom";
import { bar, button, card, eyebrow, registerPage, stackedBar } from "ui/lib/overlay";
import { FONT_MONO, TOKENS } from "ui/lib/theme";
import { walkServers } from "shared/serverWalker";

/**
 * Active Scripts page (mockup 1F) as an on-demand overlay:
 *   run ui/pages/active-scripts.js
 *
 * Network RAM stacked bar (home / cloud / rooted network), collapsible
 * per-server groups with RAM bars, script rows with threads · RAM ·
 * $/s (online) · logs/kill buttons. All data from ns.ps + getRunningScript;
 * refreshes every 2s; ✕ exits the script (on-demand per the plan — no
 * resident RAM held while the page is closed).
 */

const PANEL_ID = "afaust-ui-page-active-scripts";

interface ScriptRow {
  pid: number;
  filename: string;
  args: string;
  rawArgs: (string | number | boolean)[];
  threads: number;
  ram: number;
  moneyPerSec: number;
}

interface ServerGroup {
  host: string;
  kind: "home" | "cloud" | "network";
  used: number;
  max: number;
  scripts: ScriptRow[];
}

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  const page = registerPage(ns, PANEL_ID, "Active Scripts", "≡");
  const collapsed = new Set<string>();

  // uiDelay, not ns.sleep: the kill/logs buttons call ns from click handlers,
  // which throws (and kills this page) if an ns.sleep is concurrently awaited.
  while (!page.isClosed()) {
    if (!page.isVisible()) {
      await uiDelay(500); // hidden behind a real page — skip the fleet walk
      continue;
    }
    const groups = collectGroups(ns);
    const totalMax = groups.reduce((a, g) => a + g.max, 0);
    const totalUsed = groups.reduce((a, g) => a + g.used, 0);
    const totalIncome = ns.getTotalScriptIncome()[0];
    const totalScripts = groups.reduce((a, g) => a + g.scripts.length, 0);

    const kindColor = { home: TOKENS.cyan, cloud: "#3aa3c4", network: "#2b7f9e" } as const;
    const segments = groups.map((g) => ({ frac: totalMax > 0 ? g.used / totalMax : 0, color: kindColor[g.kind] }));

    page.render(
      `${totalScripts} scripts · ${ns.format.ram(totalUsed)} / ${ns.format.ram(totalMax)} · ` +
        `$${ns.format.number(totalIncome)}/s`,
      h(
        "div",
        null,
        card(
          { style: { marginBottom: "14px" } },
          eyebrow("NETWORK RAM"),
          stackedBar(segments),
          h(
            "div",
            { style: { display: "flex", gap: "16px", marginTop: "6px", fontSize: "10px", color: TOKENS.textSecondary } },
            legend(kindColor.home, "home"),
            legend(kindColor.cloud, "cloud"),
            legend(kindColor.network, "network"),
          ),
        ),
        ...groups
          .filter((g) => g.scripts.length > 0 || g.kind !== "network")
          .map((g) => serverCard(ns, g, collapsed)),
      ),
    );
    await uiDelay(2000);
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function legend(color: string, label: string): any {
  return h(
    "span",
    { style: { display: "inline-flex", alignItems: "center", gap: "4px" } },
    h("span", { style: { width: "8px", height: "8px", borderRadius: "2px", background: color } }),
    label,
  );
}

function collectGroups(ns: NS): ServerGroup[] {
  const hosts: string[] = [];
  walkServers(ns, (node) => void hosts.push(node.hostname));
  const cloud = new Set(ns.cloud.getServerNames());
  for (const host of cloud) if (!hosts.includes(host)) hosts.push(host);

  const groups: ServerGroup[] = [];
  for (const host of hosts) {
    if (!ns.hasRootAccess(host) || ns.getServerMaxRam(host) === 0) continue;
    const kind = host === "home" ? "home" : cloud.has(host) ? "cloud" : "network";
    const scripts: ScriptRow[] = [];
    for (const p of ns.ps(host)) {
      const rs = ns.getRunningScript(p.pid);
      if (!rs) continue;
      scripts.push({
        pid: p.pid,
        filename: p.filename,
        args: p.args.join(" "),
        rawArgs: p.args,
        threads: p.threads,
        ram: rs.ramUsage * p.threads,
        moneyPerSec: rs.onlineRunningTime > 0 ? rs.onlineMoneyMade / rs.onlineRunningTime : 0,
      });
    }
    scripts.sort((a, b) => b.ram - a.ram);
    groups.push({ host, kind, used: ns.getServerUsedRam(host), max: ns.getServerMaxRam(host), scripts });
  }
  groups.sort((a, b) => b.used - a.used);
  return groups;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function serverCard(ns: NS, g: ServerGroup, collapsedSet: Set<string>): any {
  const isCollapsed = collapsedSet.has(g.host);
  const header = h(
    "div",
    {
      style: { display: "flex", alignItems: "center", gap: "10px", cursor: "pointer" },
      onClick: () => {
        if (isCollapsed) collapsedSet.delete(g.host);
        else collapsedSet.add(g.host);
      },
    },
    h("span", { style: { color: TOKENS.textTertiary, fontSize: "10px", width: "10px" } }, isCollapsed ? "▸" : "▾"),
    h(
      "span",
      { style: { color: g.kind === "home" ? TOKENS.cyan : TOKENS.textBody, fontFamily: FONT_MONO, fontSize: "13px" } },
      g.host,
    ),
    h("div", { style: { width: "180px" } }, bar(g.max > 0 ? g.used / g.max : 0, TOKENS.cyan, 5)),
    h(
      "span",
      { style: { color: TOKENS.textSecondary, fontFamily: FONT_MONO, fontSize: "10.5px" } },
      `${ns.format.ram(g.used)} / ${ns.format.ram(g.max)}`,
    ),
    h("span", { style: { flex: 1 } }),
    h("span", { style: { color: TOKENS.textTertiary, fontSize: "10.5px" } }, `${g.scripts.length} script(s)`),
  );

  const rows = isCollapsed
    ? []
    : g.scripts.map((s) =>
        h(
          "div",
          {
            key: s.pid,
            style: {
              display: "grid",
              gridTemplateColumns: "minmax(180px,2fr) minmax(120px,2fr) 70px 90px 110px auto",
              gap: "8px",
              alignItems: "center",
              padding: "4px 0 4px 20px",
              borderTop: `1px solid ${TOKENS.borderDefault}`,
              fontSize: "11px",
            },
          },
          h("span", { style: { color: TOKENS.textBody, fontFamily: FONT_MONO } }, s.filename),
          h("span", { style: { color: TOKENS.textTertiary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, s.args),
          h("span", { style: { color: TOKENS.textSecondary, fontFamily: FONT_MONO, textAlign: "right" } }, `${s.threads}t`),
          h("span", { style: { color: TOKENS.textSecondary, fontFamily: FONT_MONO, textAlign: "right" } }, ns.format.ram(s.ram)),
          h(
            "span",
            { style: { color: s.moneyPerSec > 0 ? TOKENS.gold : TOKENS.textFaint, fontFamily: FONT_MONO, textAlign: "right" } },
            `$${ns.format.number(s.moneyPerSec)}/s`,
          ),
          h(
            "span",
            { style: { display: "flex", gap: "6px", justifyContent: "flex-end" } },
            button("logs", () => ns.ui.openTail(s.filename, g.host, ...s.rawArgs)),
            button("kill", () => void ns.kill(s.pid), "danger"),
          ),
        ),
      );

  return card({ style: { marginBottom: "8px" } }, header, ...rows);
}
