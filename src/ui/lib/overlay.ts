import { h } from "ui/lib/dom";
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

/** Full page frame: title bar with ✕ (calls onClose), scrollable body. */
export function pageShell(title: string, subtitle: string, onClose: () => void, ...children: El[]): El {
  return h(
    "div",
    {
      style: {
        position: "fixed",
        top: 0,
        left: "70px",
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
