import { NS } from "../../../NetScriptDefinitions";

/** The game's theme shape (the interface itself isn't exported by the d.ts). */
type UserInterfaceTheme = ReturnType<NS["ui"]["getTheme"]>;

/**
 * Design tokens from the UI redesign handoff
 * ("Bitburner interface redesign/design_handoff_bitburner_ui/README.md"),
 * expressed three ways:
 *   1. TOKENS       — the raw palette, single source of truth
 *   2. gameTheme()  — mapping onto the game's 41 sanctioned theme keys
 *                     (ns.ui.setTheme; validated hex-only, so this is the
 *                     stable, update-proof layer)
 *   3. chromeCss()  — injected CSS for what the theme schema can't express:
 *                     the two-font system, card radii, scrollbars. This layer
 *                     targets MUI utility classes and is BEST-EFFORT — a game
 *                     update can rename classes; ui/reset.js removes it all.
 */

export const TOKENS = {
  bgApp: "#0a0d12",
  bgRail: "#0c1016",
  bgPanel: "#0e141b",
  bgPanelDeep: "#0c1117",
  bgSidebar: "#0c1118",
  bgActive: "#152430",
  borderDefault: "#1a232e",
  borderCard: "#22303e",
  borderFocus: "#2a4152",
  borderAccent: "#1f4451",
  textPrimary: "#f0f6fb",
  textBody: "#dbe7f0",
  textSecondary: "#7d8fa1",
  textTertiary: "#55677a",
  textFaint: "#3d4d5e",
  cyan: "#4cc9e8",
  green: "#59e0a5",
  gold: "#e6c069",
  goldDim: "#8a7a4d",
  red: "#ee7272",
  redBorder: "#4a2530",
  redBg: "#231114",
  violet: "#9d8cff",
  pink: "#f2a3c0",
  track: "#1a232e",
} as const;

/** UI chrome face (labels, buttons, prose). */
export const FONT_SANS = `"IBM Plex Sans", "Segoe UI", sans-serif`;
/** Numbers, code, server names, terminal — and the game-wide default. */
export const FONT_MONO = `"JetBrains Mono", "Cascadia Code", monospace`;

/** id of the injected chrome stylesheet (ui/reset.js removes it). */
export const STYLE_ID = "afaust-ui-chrome-css";
/** id of the injected icon-rail stylesheet. */
export const RAIL_STYLE_ID = "afaust-ui-rail-css";
/** id of the HUD panel container. */
export const HUD_ID = "afaust-ui-hud";
/** In-game file where apply.js backs up the player's pre-existing theme. */
export const BACKUP_FILE = "ui/theme-backup.txt";

/**
 * The handoff palette expressed in the game's own theme schema. Only listed
 * keys change; everything else keeps the player's current value (apply.js
 * merges over ns.ui.getTheme()).
 */
export function gameTheme(): Partial<UserInterfaceTheme> {
  return {
    backgroundprimary: TOKENS.bgApp,
    backgroundsecondary: TOKENS.bgRail,
    well: TOKENS.bgPanelDeep,
    welllight: TOKENS.bgActive,
    button: TOKENS.bgActive,
    black: TOKENS.bgApp,
    white: TOKENS.textPrimary,

    primarylight: TOKENS.textPrimary,
    primary: TOKENS.textBody,
    primarydark: TOKENS.textSecondary,
    secondarylight: TOKENS.textSecondary,
    secondary: TOKENS.textTertiary,
    secondarydark: TOKENS.textFaint,
    disabled: TOKENS.textFaint,

    successlight: TOKENS.green,
    success: TOKENS.green,
    successdark: "#2f8f68",
    errorlight: TOKENS.red,
    error: TOKENS.red,
    errordark: TOKENS.redBorder,
    warninglight: TOKENS.gold,
    warning: TOKENS.gold,
    warningdark: TOKENS.goldDim,
    infolight: TOKENS.cyan,
    info: TOKENS.cyan,
    infodark: "#2b7f9e",

    money: TOKENS.gold,
    hp: TOKENS.green,
    hack: TOKENS.cyan,
    combat: TOKENS.textBody,
    cha: TOKENS.pink,
    int: TOKENS.violet,
    rep: TOKENS.cyan,
    maplocation: TOKENS.cyan,
  };
}

/**
 * Chrome polish the theme schema can't express. Deliberately conservative:
 * fonts, radii, scrollbars, button text-transform — no layout surgery. The
 * proportional face is applied ONLY to buttons/tabs/tooltips; making it the
 * global font would deface the terminal, so the game-wide default (via
 * ns.ui.setStyles) stays mono per the handoff's two-font system.
 */
export function chromeCss(): string {
  return `
@import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&display=swap');

/* --- two-font system: proportional face on chrome only --- */
.MuiButton-root, .MuiTab-root, .MuiTooltip-tooltip, .MuiMenuItem-root,
.MuiFormControlLabel-label, .MuiInputLabel-root, .MuiChip-label {
  font-family: ${FONT_SANS} !important;
}
.MuiButton-root { text-transform: none; letter-spacing: 0.01em; }

/* --- card / control shaping --- */
.MuiButton-root { border-radius: 8px; }
.MuiPaper-root { border-radius: 10px; }
.MuiTooltip-tooltip {
  background: ${TOKENS.bgPanel};
  border: 1px solid ${TOKENS.borderCard};
  border-radius: 8px;
}

/* --- scrollbars --- */
*::-webkit-scrollbar { width: 10px; height: 10px; }
*::-webkit-scrollbar-track { background: ${TOKENS.bgApp}; }
*::-webkit-scrollbar-thumb {
  background: ${TOKENS.borderCard};
  border-radius: 5px;
  border: 2px solid ${TOKENS.bgApp};
}
*::-webkit-scrollbar-thumb:hover { background: ${TOKENS.borderFocus}; }
`;
}

/**
 * Icon rail (mockup 1A) via CSS reskin of the REAL sidebar — the review's
 * recommended approach: navigation stays native (no hiding, no click
 * driving), we only narrow the drawer and hide the text labels. Targets only
 * stable MUI utility classes; flag-gated (apply --rail) and fully removable.
 * Tooltips on hover come from the game's own collapsed-item behavior where
 * available; otherwise icons alone match the mock's 60px rail.
 */
export function railCss(): string {
  return `
.MuiDrawer-root, .MuiDrawer-paper { width: 64px !important; }
.MuiDrawer-paper {
  overflow-x: hidden !important;
  background: ${TOKENS.bgRail} !important;
  border-right: 1px solid ${TOKENS.borderDefault};
}
.MuiDrawer-paper .MuiListItemText-root { display: none; }
.MuiDrawer-paper .MuiListItem-root {
  justify-content: center;
  border-radius: 8px;
  margin: 2px 8px;
  padding: 8px 0 !important;
  width: 48px !important;
}
.MuiDrawer-paper .MuiListItemIcon-root {
  min-width: 0 !important;
  justify-content: center;
}
.MuiDrawer-paper .Mui-selected {
  background: ${TOKENS.bgActive} !important;
  box-shadow: inset 2px 0 0 ${TOKENS.cyan};
}
`;
}
