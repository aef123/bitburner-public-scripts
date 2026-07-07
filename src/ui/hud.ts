import { NS } from "../../NetScriptDefinitions";
import { getReact, h, renderPanel, unmountPanel } from "ui/lib/dom";
import { FONT_MONO, FONT_SANS, HUD_ID, TOKENS } from "ui/lib/theme";

/**
 * Docked HUD (handoff mockup 1A, scripts-only edition): a fixed panel on the
 * right edge showing money + earn rate, HP, skill levels, and current city.
 * All data comes from ns.getPlayer(); the money rate is computed from a
 * rolling 60-second sample window.
 *
 * Resident: re-renders once a second until killed. Cleans its DOM up via
 * ns.atExit, so killing it from the process list (or ui/reset.js) leaves no
 * trace. Collapse it with the ▸ button in its header (state survives
 * re-renders — it's React state in the same mounted tree).
 *
 * Launched by ui/apply.js; standalone: run ui/hud.js
 */

const SAMPLE_WINDOW_MS = 60_000;

interface HudData {
  money: number;
  ratePerSec: number;
  hp: { current: number; max: number };
  skills: { label: string; value: number; color: string }[];
  city: string;
  moneyText: string;
  rateText: string;
}

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  ns.atExit(() => unmountPanel(HUD_ID));

  const samples: { t: number; money: number }[] = [];

  while (true) {
    const player = ns.getPlayer();
    const now = performance.now();
    samples.push({ t: now, money: player.money });
    while (samples.length > 2 && samples[0].t < now - SAMPLE_WINDOW_MS) samples.shift();
    const span = (now - samples[0].t) / 1000;
    const ratePerSec = span > 1 ? (player.money - samples[0].money) / span : 0;

    const data: HudData = {
      money: player.money,
      ratePerSec,
      hp: { current: player.hp.current, max: player.hp.max },
      skills: [
        { label: "Hack", value: player.skills.hacking, color: TOKENS.cyan },
        { label: "Str", value: player.skills.strength, color: TOKENS.textBody },
        { label: "Def", value: player.skills.defense, color: TOKENS.textBody },
        { label: "Dex", value: player.skills.dexterity, color: TOKENS.textBody },
        { label: "Agi", value: player.skills.agility, color: TOKENS.textBody },
        { label: "Cha", value: player.skills.charisma, color: TOKENS.pink },
      ],
      city: String(player.city),
      moneyText: "$" + ns.format.number(player.money),
      rateText: (ratePerSec >= 0 ? "+$" : "-$") + ns.format.number(Math.abs(ratePerSec)) + "/s",
    };

    renderPanel(HUD_ID, h(Hud, { data }));
    await ns.sleep(1000);
  }
}

/** One stat row: label left, mono value right. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function row(label: string, value: string, valueColor: string): any {
  return h(
    "div",
    { style: { display: "flex", justifyContent: "space-between", alignItems: "baseline", padding: "3px 0" } },
    h("span", { style: { color: TOKENS.textSecondary, fontFamily: FONT_SANS, fontSize: "11px" } }, label),
    h("span", { style: { color: valueColor, fontFamily: FONT_MONO, fontSize: "12.5px" } }, value),
  );
}

/** The HUD component. Collapse state is React state, so it survives the 1s re-renders. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function Hud(props: { data: HudData }): any {
  const [collapsed, setCollapsed] = getReact().useState(false) as [boolean, (v: boolean) => void];
  const d = props.data;

  const header = h(
    "div",
    {
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        padding: "8px 12px",
        borderBottom: collapsed ? "none" : `1px solid ${TOKENS.borderDefault}`,
        cursor: "pointer",
      },
      onClick: () => setCollapsed(!collapsed),
    },
    h(
      "span",
      {
        style: {
          color: TOKENS.textSecondary,
          fontFamily: FONT_MONO,
          fontSize: "9.5px",
          letterSpacing: "0.14em",
        },
      },
      "HUD",
    ),
    h("span", { style: { color: TOKENS.textTertiary, fontSize: "11px" } }, collapsed ? "◂" : "▸"),
  );

  const hpFrac = d.hp.max > 0 ? d.hp.current / d.hp.max : 0;
  const body = collapsed
    ? null
    : h(
        "div",
        { style: { padding: "8px 12px 12px" } },
        // money + rate
        h(
          "div",
          { style: { paddingBottom: "6px", borderBottom: `1px solid ${TOKENS.borderDefault}`, marginBottom: "6px" } },
          h("div", { style: { color: TOKENS.gold, fontFamily: FONT_MONO, fontSize: "16px", fontWeight: 600 } }, d.moneyText),
          h(
            "div",
            {
              style: {
                color: d.ratePerSec >= 0 ? TOKENS.green : TOKENS.red,
                fontFamily: FONT_MONO,
                fontSize: "11px",
              },
            },
            d.rateText,
          ),
        ),
        // HP pill
        h(
          "div",
          { style: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "3px 0" } },
          h("span", { style: { color: TOKENS.textSecondary, fontFamily: FONT_SANS, fontSize: "11px" } }, "HP"),
          h(
            "span",
            {
              style: {
                color: TOKENS.green,
                background: "#10231b",
                border: "1px solid #1c3a2c",
                borderRadius: "20px",
                padding: "1px 8px",
                fontFamily: FONT_MONO,
                fontSize: "11px",
              },
            },
            `${Math.round(d.hp.current)}/${Math.round(d.hp.max)}`,
          ),
        ),
        // HP bar
        h(
          "div",
          { style: { height: "4px", background: TOKENS.track, borderRadius: "2px", margin: "2px 0 8px" } },
          h("div", {
            style: {
              width: `${Math.round(hpFrac * 100)}%`,
              height: "100%",
              background: TOKENS.green,
              borderRadius: "2px",
              transition: "width 300ms ease",
            },
          }),
        ),
        // skills
        ...d.skills.map((s) => row(s.label, String(s.value), s.color)),
        // city
        h(
          "div",
          { style: { marginTop: "6px", paddingTop: "6px", borderTop: `1px solid ${TOKENS.borderDefault}` } },
          row("City", d.city, TOKENS.textBody),
        ),
      );

  return h(
    "div",
    {
      style: {
        position: "fixed",
        top: "70px",
        right: "8px",
        width: collapsed ? "88px" : "232px",
        background: TOKENS.bgSidebar,
        border: `1px solid ${TOKENS.borderDefault}`,
        borderRadius: "10px",
        // Above page content and the drawer (1200), BELOW game dialogs (1300),
        // snackbars (1400) and tooltips (1500) — a HUD must never cover a
        // confirmation modal.
        zIndex: 1290,
        boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
      },
    },
    header,
    body,
  );
}
