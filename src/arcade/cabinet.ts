import { getReact, h, Vendor } from "arcade/lib/realm";
import { StyledRun, TerminalState } from "arcade/glkote";
import { createZorkSession, ZorkSession } from "arcade/session";
import { ArcadeGame, GAMES } from "arcade/config";

/**
 * The arcade cabinet UI, built with React.createElement (no JSX/MUI so it
 * ships through the tsc-only pipeline). A single root component the arcade
 * script renders once via ns.printRaw; it manages menu ↔ game state with
 * hooks and re-renders itself in place. Ported from the game's ZorkRoot +
 * ZorkTerminal, restyled with inline styles from the player's theme.
 */

/** Colors pulled from ns.ui.getTheme(), passed down to every view. */
export interface Colors {
  primary: string;
  primarydark: string;
  secondary: string;
  info: string;
  error: string;
  background: string;
}

export interface CabinetProps {
  colors: Colors;
  vendor: Vendor;
  /** Story bytes per game key, preloaded from in-game files (no network). */
  stories: Record<string, Uint8Array>;
  /** Called when the player picks "Quit arcade" — the script then exits. */
  onQuit: () => void;
}

const MONO = '"Lucida Console", "Consolas", monospace';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function Cabinet(props: CabinetProps): any {
  const [game, setGame] = getReact().useState(null) as [ArcadeGame | null, (g: ArcadeGame | null) => void];
  const c = props.colors;

  if (!game) {
    return h(
      "div",
      { style: { fontFamily: MONO, color: c.primary, padding: "12px 16px", minWidth: "720px" } },
      h("div", { style: { fontSize: "20px", marginBottom: "4px" } }, "▚ NEW TOKYO ARCADE ▞"),
      h(
        "div",
        { style: { color: c.secondary, fontSize: "12px", marginBottom: "14px" } },
        "Insert coin. Select a cabinet.",
      ),
      ...GAMES.map((g) =>
        h(
          "button",
          {
            key: g.key,
            onClick: () => setGame(g),
            style: {
              display: "block",
              width: "100%",
              textAlign: "left",
              background: "transparent",
              color: c.primary,
              border: `1px solid ${c.primarydark}`,
              borderRadius: "6px",
              padding: "10px 14px",
              marginBottom: "8px",
              cursor: "pointer",
              fontFamily: MONO,
              fontSize: "14px",
            },
          },
          g.title,
        ),
      ),
      h(
        "button",
        {
          onClick: props.onQuit,
          style: {
            background: "transparent",
            color: c.secondary,
            border: "none",
            cursor: "pointer",
            fontFamily: MONO,
            fontSize: "12px",
            marginTop: "6px",
          },
        },
        "› Quit arcade",
      ),
    );
  }

  return h(GameView, {
    game,
    colors: c,
    vendor: props.vendor,
    story: props.stories[game.key],
    onBack: () => setGame(null),
  });
}

interface GameViewProps {
  game: ArcadeGame;
  colors: Colors;
  vendor: Vendor;
  story: Uint8Array | undefined;
  onBack: () => void;
}

/** Runs a ZVM session on the preloaded story, renders the terminal. Mirrors ZorkRoot. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function GameView(props: GameViewProps): any {
  const react = getReact();
  const [state, setState] = react.useState(null) as [TerminalState | null, (s: TerminalState | null) => void];
  const [loadError, setLoadError] = react.useState("") as [string, (s: string) => void];
  const sessionRef = react.useRef(null) as { current: ZorkSession | null };
  const c = props.colors;

  react.useEffect(() => {
    if (!props.story) {
      setLoadError(`story for ${props.game.key} not found — was install.js run?`);
      return;
    }
    try {
      sessionRef.current = createZorkSession(props.story, props.game.key, setState, props.vendor);
    } catch (err) {
      setLoadError(String(err));
    }
    return () => {
      sessionRef.current?.dispose();
      sessionRef.current = null;
    };
  }, [props.game]);

  const backBar = h(
    "div",
    { style: { display: "flex", alignItems: "center", gap: "12px", marginBottom: "6px" } },
    h(
      "button",
      {
        onClick: props.onBack,
        style: {
          background: "transparent",
          color: c.secondary,
          border: `1px solid ${c.primarydark}`,
          borderRadius: "6px",
          padding: "3px 10px",
          cursor: "pointer",
          fontFamily: MONO,
          fontSize: "12px",
        },
      },
      "‹ Back",
    ),
    h("span", { style: { color: c.primary, fontFamily: MONO, fontSize: "15px" } }, props.game.title),
  );

  if (loadError) {
    return h(
      "div",
      { style: { fontFamily: MONO, padding: "12px 16px" } },
      backBar,
      h("div", { style: { color: c.error } }, `This machine is broken. (${loadError})`),
    );
  }
  if (!state) {
    return h(
      "div",
      { style: { fontFamily: MONO, padding: "12px 16px" } },
      backBar,
      h("div", { style: { color: c.primary } }, "The cabinet flickers to life..."),
    );
  }

  const glkote = () => sessionRef.current?.glkote;
  return h(
    "div",
    { style: { fontFamily: MONO, padding: "12px 16px" } },
    backBar,
    h(Terminal, {
      state,
      colors: c,
      onLine: (text: string) => glkote()?.sendLine(text),
      onChar: (key: string) => glkote()?.sendChar(key),
      onFileref: (v: { filename: string; usage: string } | null) => glkote()?.sendFileref(v),
    }),
    h(
      "div",
      { style: { color: c.secondary, fontSize: "12px", marginTop: "8px" } },
      'Type "save" / "restore" to keep progress. It is pitch black. You are likely to be eaten by a grue.',
    ),
  );
}

interface TerminalProps {
  state: TerminalState;
  colors: Colors;
  onLine: (text: string) => void;
  onChar: (key: string) => void;
  onFileref: (value: { filename: string; usage: string } | null) => void;
}

function runStyle(run: StyledRun): Record<string, string> {
  const style: Record<string, string> = {};
  if (run.style === "emphasized") style.fontStyle = "italic";
  if (run.style === "subheader" || run.style === "header") style.fontWeight = "bold";
  return style;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function line(runs: StyledRun[]): any {
  return h(
    "div",
    { style: { whiteSpace: "pre-wrap", minHeight: "18px" } },
    ...runs.map((run, i) => h("span", { key: i, style: runStyle(run) }, run.text)),
  );
}

/** Retro terminal renderer. Mirrors ZorkTerminal; inline styles from theme. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function Terminal(props: TerminalProps): any {
  const react = getReact();
  const s = props.state;
  const c = props.colors;
  const [entry, setEntry] = react.useState("") as [string, (v: string) => void];
  const [slotName, setSlotName] = react.useState("") as [string, (v: string) => void];
  const [history, setHistory] = react.useState([]) as [string[], (v: string[]) => void];
  const [historyIndex, setHistoryIndex] = react.useState(-1) as [number, (v: number) => void];
  const scrollRef = react.useRef(null) as { current: HTMLDivElement | null };
  const inputRef = react.useRef(null) as { current: HTMLInputElement | null };

  react.useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    inputRef.current?.focus();
  }, [s]);

  // The game prints its own "> " prompt as the last buffer line while line
  // input is pending; render the input as a continuation of it, not a double.
  const lastLine = s.bufferLines[s.bufferLines.length - 1];
  const inlineInput =
    !!s.inputRequest &&
    !s.filePrompt &&
    !!lastLine &&
    lastLine.map((r) => r.text).join("").trim().length <= 2;

  const monoBase = { fontFamily: MONO, fontSize: "14px", lineHeight: "18px" };

  const keyDown = (event: KeyboardEvent): void => {
    event.stopPropagation(); // keep keystrokes out of Bitburner hotkeys
    if (s.inputRequest?.type === "char") {
      event.preventDefault();
      props.onChar(event.key.length === 1 ? event.key : event.key.toLowerCase());
      return;
    }
    if (event.key === "Enter") {
      const text = entry;
      setEntry("");
      if (text.trim()) setHistory([...history, text]);
      setHistoryIndex(-1);
      props.onLine(text);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const idx = historyIndex < 0 ? history.length - 1 : Math.max(0, historyIndex - 1);
      if (history[idx] !== undefined) {
        setHistoryIndex(idx);
        setEntry(history[idx]);
      }
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      const idx = historyIndex + 1;
      if (idx >= history.length) {
        setHistoryIndex(-1);
        setEntry("");
      } else {
        setHistoryIndex(idx);
        setEntry(history[idx]);
      }
    }
  };

  const grid = h(
    "div",
    { style: { background: c.primary, color: c.background, padding: "0 8px", ...monoBase } },
    s.gridLines.length > 0
      ? s.gridLines.map((runs, i) => h("div", { key: i }, line(runs)))
      : h("div", { style: { minHeight: "18px" } }),
  );

  const bufferChildren = (inlineInput ? s.bufferLines.slice(0, -1) : s.bufferLines).map((runs, i) =>
    h("div", { key: i }, line(runs)),
  );
  if (s.error) bufferChildren.push(h("div", { key: "err", style: { color: c.error, ...monoBase } }, `[ ${s.error} ]`));
  if (s.disabled && !s.error && !s.filePrompt) {
    bufferChildren.push(
      h("div", { key: "idle", style: { color: c.secondary, ...monoBase } }, "[ The cabinet hums quietly. Press Back to leave. ]"),
    );
  }

  const inputRow =
    s.inputRequest && !s.filePrompt
      ? h(
          "div",
          { key: "in", style: { display: "flex", alignItems: "baseline" } },
          inlineInput
            ? h("span", { style: { ...monoBase, whiteSpace: "pre" } }, lastLine.map((r) => r.text).join(""))
            : h("span", { style: monoBase }, ">"),
          h("input", {
            ref: inputRef,
            value: entry,
            autoFocus: true,
            maxLength: s.inputRequest.maxlen,
            "aria-label": "Zork command input",
            onChange: (e: { target: { value: string } }) => setEntry(e.target.value),
            onKeyDown: keyDown,
            style: {
              flex: 1,
              background: "transparent",
              color: c.primary,
              border: "none",
              outline: "none",
              padding: 0,
              ...monoBase,
            },
          }),
        )
      : null;
  if (inputRow) bufferChildren.push(inputRow);

  const filePrompt = s.filePrompt
    ? h(
        "div",
        { key: "file", style: { display: "flex", alignItems: "baseline", gap: "8px" } },
        h(
          "span",
          { style: { color: c.info, ...monoBase } },
          s.filePrompt.filemode === "read" ? "Restore from slot:" : "Save to slot:",
        ),
        h("input", {
          value: slotName,
          autoFocus: true,
          placeholder: "slot name",
          onChange: (e: { target: { value: string } }) => setSlotName(e.target.value),
          onKeyDown: (e: KeyboardEvent) => {
            e.stopPropagation();
            if (e.key === "Enter" && slotName.trim()) {
              props.onFileref({ filename: slotName.trim(), usage: s.filePrompt?.filetype ?? "save" });
              setSlotName("");
            }
          },
          style: { background: "transparent", color: c.primary, border: `1px solid ${c.primarydark}`, ...monoBase },
        }),
        h(
          "button",
          {
            onClick: () => props.onFileref(null),
            style: { background: "transparent", color: c.secondary, border: `1px solid ${c.primarydark}`, cursor: "pointer" },
          },
          "Cancel",
        ),
      )
    : null;
  if (filePrompt) bufferChildren.push(filePrompt);

  return h(
    "div",
    {
      style: {
        width: "740px",
        border: `1px solid ${c.primary}`,
        background: c.background,
      },
    },
    grid,
    h("div", { ref: scrollRef, style: { height: "430px", overflowY: "auto", padding: "8px", color: c.primary, ...monoBase } }, ...bufferChildren),
  );
}
