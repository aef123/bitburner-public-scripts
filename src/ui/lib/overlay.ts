import { NS } from "../../../NetScriptDefinitions";
import { getDoc, h, renderPanel, unmountPanel } from "ui/lib/dom";
import { PAGE_SHOW_EVENT, RAIL_STRIP_ID, SECTION_LABELS } from "ui/lib/nav";
import { FONT_MONO, FONT_SANS, TOKENS } from "ui/lib/theme";

/**
 * Shared chrome for on-demand overlay pages (ui/pages/*). Pages are
 * position:fixed overlays on document.body — never injected into React's own
 * containers — sized to cover the content area while leaving the sidebar
 * visible. They OCCLUDE the game page below (fixed overlays don't reflow the
 * game); that's fine because a page is open only while its script runs and
 * closes via ✕ (which exits the script).
 */

/** Above content/drawer (1200), BELOW game dialogs (1300) and tooltips (1500). */
export const PAGE_Z = 1290;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type El = any;

export interface PageHandle {
  /** False once the user hit ✕ — the page's main loop should exit. */
  isClosed: () => boolean;
  /** False while the page is hidden behind a real game page. */
  isVisible: () => boolean;
  /** Supply this refresh's subtitle + body; painted only when visible. */
  render: (subtitle: string, body: El) => void;
}

/** Get-or-create the rail strip (the custom pages' "side panel links"). */
export function ensureStrip(): HTMLElement {
  const doc = getDoc();
  let strip = doc.getElementById(RAIL_STRIP_ID);
  if (!strip) {
    strip = doc.createElement("div");
    strip.id = RAIL_STRIP_ID;
    strip.setAttribute("data-afaust-ui", "panel");
    strip.style.cssText =
      `position:fixed;left:8px;bottom:12px;width:48px;z-index:1250;display:flex;` +
      `flex-direction:column;gap:6px;`;
    doc.body.appendChild(strip);
  }
  return strip;
}

/**
 * Add a rail-strip icon button for a custom page if one doesn't already
 * exist. Returns true when this call created it (the caller then owns its
 * removal); false when it already existed (someone else owns it).
 */
export function ensureRailButton(panelId: string, label: string, icon: string, onclick: () => void): boolean {
  const doc = getDoc();
  if (doc.getElementById(`${panelId}-railbtn`)) return false;
  const btn = doc.createElement("button");
  btn.id = `${panelId}-railbtn`;
  btn.setAttribute("data-page-id", panelId);
  btn.setAttribute("data-page-label", label);
  btn.title = label;
  btn.textContent = icon;
  btn.style.cssText =
    `width:48px;height:40px;border-radius:8px;background:${TOKENS.bgActive};` +
    `color:${TOKENS.cyan};border:1px solid ${TOKENS.borderAccent};cursor:pointer;font-size:16px;`;
  btn.onclick = onclick;
  ensureStrip().appendChild(btn);
  return true;
}

/**
 * Make an overlay behave like "just another page": registers an icon button
 * in a strip docked beneath the icon rail, hides the overlay whenever the
 * player navigates via the REAL sidebar (so game pages show through), and
 * brings it back when its rail icon is clicked or the palette selects it
 * (PAGE_SHOW_EVENT — which also hides any OTHER custom page, so overlays
 * never stack invisibly). ✕ closes for real: the page script exits and its
 * icon disappears. All listeners/DOM are torn down via ns.atExit, which is
 * registered before anything is mounted.
 */
export function registerPage(ns: NS, id: string, title: string, icon: string): PageHandle {
  const doc = getDoc();
  let visible = true;
  let closed = false;
  let lastSubtitle = "";
  let lastBody: El = null;

  const paint = (): void => {
    renderPanel(
      id,
      visible && !closed
        ? pageShell(title, lastSubtitle, () => {
            closed = true;
            paint();
          }, lastBody)
        : h("div", null),
    );
  };

  // Real-sidebar navigation hides the overlay (section headers only toggle).
  // Clicks the palette rerouted to a custom page are marked and skipped —
  // the PAGE_SHOW_EVENT they dispatch manages visibility instead.
  const onDocClick = (e: MouseEvent): void => {
    if ((e as unknown as { afaustRerouted?: boolean }).afaustRerouted) return;
    const item = (e.target as HTMLElement | null)?.closest?.(".MuiDrawer-paper .MuiListItem-root");
    if (!item) return;
    const label = (item.textContent ?? "").replace(/\d+$/, "").trim();
    if (SECTION_LABELS.has(label)) return;
    if (visible) {
      visible = false;
      paint();
    }
  };
  const onShow = (e: Event): void => {
    const wanted = (e as CustomEvent).detail === id;
    if (visible !== wanted) {
      visible = wanted;
      paint();
    }
  };

  // The game can take the whole screen without a sidebar click (Focus work
  // from the Overview, infiltration, BitVerse) — it hides the sidebar when it
  // does. Watch for that and get out of the way immediately. The same timer
  // re-paints when the drawer's width changes (open/collapse toggle) so the
  // page overlay hugs the sidebar's edge instead of covering it. Plain
  // timer, no ns calls.
  let lastDrawerW = -1;
  const drawerWatch = setInterval(() => {
    if (!visible) return;
    const w = drawerWidth();
    if (w === 0) {
      visible = false;
      paint();
    } else if (Math.abs(w - lastDrawerW) > 1) {
      lastDrawerW = w;
      paint();
    }
  }, 300);

  ns.atExit(() => {
    clearInterval(drawerWatch);
    doc.removeEventListener("click", onDocClick, true);
    doc.removeEventListener(PAGE_SHOW_EVENT, onShow);
    if (createdButton) {
      doc.getElementById(`${id}-railbtn`)?.remove();
      const strip = doc.getElementById(RAIL_STRIP_ID);
      if (strip && strip.childElementCount === 0) strip.remove();
    }
    unmountPanel(id);
  });
  doc.addEventListener("click", onDocClick, true);
  doc.addEventListener(PAGE_SHOW_EVENT, onShow);

  // Rail icon (plain DOM in OUR strip — never inside React's containers).
  // The palette usually owns these buttons (its launch-or-show onclick covers
  // both cases); this only creates one when the page runs without the palette,
  // and only removes it on exit if it created it.
  const createdButton = ensureRailButton(id, title, icon, () =>
    doc.dispatchEvent(new CustomEvent(PAGE_SHOW_EVENT, { detail: id })),
  );

  // Take the front on launch (hides any other custom page).
  doc.dispatchEvent(new CustomEvent(PAGE_SHOW_EVENT, { detail: id }));

  return {
    isClosed: () => closed,
    isVisible: () => visible && !closed,
    render: (subtitle: string, body: El): void => {
      lastSubtitle = subtitle;
      lastBody = body;
      paint();
    },
  };
}

/** The sidebar's current on-screen width (0 when the game hides it). */
export function drawerWidth(): number {
  return getDoc().querySelector(".MuiDrawer-paper")?.getBoundingClientRect().width ?? 0;
}

/**
 * Full page frame: title bar with ✕ (calls onClose), scrollable body. Starts
 * at the sidebar's CURRENT right edge — a fixed offset would cover most of an
 * open drawer, which reads as "clicking a link slid my sidebar closed".
 */
export function pageShell(title: string, subtitle: string, onClose: () => void, ...children: El[]): El {
  return h(
    "div",
    {
      style: {
        position: "fixed",
        top: 0,
        left: `${Math.round(drawerWidth())}px`,
        right: 0,
        bottom: 0,
        zIndex: PAGE_Z,
        background: TOKENS.bgApp,
        borderLeft: `1px solid ${TOKENS.borderDefault}`,
        display: "flex",
        flexDirection: "column",
        fontFamily: FONT_SANS,
      },
    },
    h(
      "div",
      {
        style: {
          display: "flex",
          alignItems: "baseline",
          gap: "12px",
          padding: "16px 26px 12px",
          borderBottom: `1px solid ${TOKENS.borderDefault}`,
        },
      },
      h("span", { style: { color: TOKENS.textPrimary, fontSize: "20px", fontWeight: 700 } }, title),
      h("span", { style: { color: TOKENS.textSecondary, fontSize: "12px", flex: 1 } }, subtitle),
      h(
        "button",
        {
          onClick: onClose,
          style: {
            background: "transparent",
            color: TOKENS.textSecondary,
            border: `1px solid ${TOKENS.borderCard}`,
            borderRadius: "8px",
            padding: "4px 12px",
            cursor: "pointer",
            fontFamily: FONT_SANS,
          },
        },
        "✕ close",
      ),
    ),
    h("div", { style: { flex: 1, overflowY: "auto", padding: "18px 26px" } }, ...children),
  );
}

/** Card container (bg/panel, card border, 10px radius). */
export function card(props: { style?: Record<string, unknown> } | null, ...children: El[]): El {
  return h(
    "div",
    {
      style: {
        background: TOKENS.bgPanel,
        border: `1px solid ${TOKENS.borderCard}`,
        borderRadius: "10px",
        padding: "13px 16px",
        ...(props?.style ?? {}),
      },
    },
    ...children,
  );
}

/** Mono eyebrow label (9.5px, letter-spaced) used as card/section titles. */
export function eyebrow(text: string, color: string = TOKENS.textSecondary): El {
  return h(
    "div",
    {
      style: {
        color,
        fontFamily: FONT_MONO,
        fontSize: "9.5px",
        letterSpacing: "0.14em",
        textTransform: "uppercase",
        marginBottom: "6px",
      },
    },
    text,
  );
}

/** Horizontal progress bar. */
export function bar(frac: number, color: string, height = 5): El {
  return h(
    "div",
    { style: { height: `${height}px`, background: TOKENS.track, borderRadius: `${height / 2}px`, overflow: "hidden" } },
    h("div", {
      style: {
        width: `${Math.max(0, Math.min(100, frac * 100)).toFixed(1)}%`,
        height: "100%",
        background: color,
        transition: "width 300ms ease",
      },
    }),
  );
}

/** Label-left / mono-value-right row. */
export function statRow(label: string, value: string, valueColor: string = TOKENS.textBody): El {
  return h(
    "div",
    { style: { display: "flex", justifyContent: "space-between", alignItems: "baseline", padding: "2px 0" } },
    h("span", { style: { color: TOKENS.textSecondary, fontSize: "11px" } }, label),
    h("span", { style: { color: valueColor, fontFamily: FONT_MONO, fontSize: "12px" } }, value),
  );
}

/** Small ghost/primary button. */
export function button(label: string, onClick: () => void, kind: "primary" | "ghost" | "danger" = "ghost"): El {
  const styles: Record<string, Record<string, string>> = {
    primary: { background: TOKENS.cyan, color: "#06131a", border: "1px solid transparent" },
    ghost: { background: "transparent", color: TOKENS.textBody, border: `1px solid ${TOKENS.borderCard}` },
    danger: { background: "transparent", color: TOKENS.red, border: `1px solid ${TOKENS.redBorder}` },
  };
  return h(
    "button",
    {
      onClick,
      style: {
        ...styles[kind],
        borderRadius: "8px",
        padding: "3px 10px",
        fontSize: "11px",
        fontFamily: FONT_SANS,
        cursor: "pointer",
      },
    },
    label,
  );
}

/** Segments → stacked horizontal bar (e.g. network RAM by group). */
export function stackedBar(segments: { frac: number; color: string }[], height = 14): El {
  return h(
    "div",
    {
      style: {
        display: "flex",
        gap: "2px",
        height: `${height}px`,
        background: TOKENS.track,
        borderRadius: "7px",
        overflow: "hidden",
      },
    },
    ...segments
      .filter((s) => s.frac > 0.001)
      .map((s) => h("div", { style: { width: `${(s.frac * 100).toFixed(2)}%`, background: s.color } })),
  );
}
