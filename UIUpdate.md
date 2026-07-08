# Bitburner UI Customization from Scripts

How much of the Bitburner UI can be customized **purely from in-game scripts** (the NS API + browser realm), without modifying the game's source code.

Short version: **way more than the API suggests.** Scripts run in the same browser realm as the game, so the sanctioned `ns.ui` API is just the polite front door — `React`, `ReactDOM`, `window`, and `document` are all real globals your scripts can touch directly. The ceiling isn't the API; it's "anything a browser userscript could do to a live DOM."

All source file/line references below point at the game repo (`bitburner-src`), for reference only. This repo (`bitburner-scripts`) consumes the API — no source changes needed.

---

## The sanctioned API (`ns.ui`) — and it's all free

Every `ns.ui.*` function and the raw-render functions cost **0 GB RAM** (`src/Netscript/RamCostGenerator.ts:440`), so they can be called freely. Implementation: `src/NetscriptFunctions/UserInterface.ts`. Types: `src/ScriptEditor/NetscriptDefinitions.d.ts` (`interface UserInterface`, ~line 6852).

### Theme / colors — `ns.ui.setTheme()`

Recolors the **entire** UI, but only the fixed palette: 41 named color keys, each value strictly validated against a hex-color regex. Unknown keys are stripped; non-hex values throw and the change is rejected. You **cannot** smuggle CSS through the theme.

Type: `interface UserInterfaceTheme` (`NetscriptDefinitions.d.ts:11153`). Keys:

```
primarylight, primary, primarydark,
successlight, success, successdark,
errorlight, error, errordark,
secondarylight, secondary, secondarydark,
warninglight, warning, warningdark,
infolight, info, infodark,
welllight, well, white, black,
hp, money, hack, combat, cha, int, rep, disabled,
backgroundprimary, backgroundsecondary, button, maplocation,
bnlvl0, bnlvl1, bnlvl2, bnlvl3
```

Related: `ns.ui.getTheme()`, `ns.ui.resetTheme()`.

### Typography — `ns.ui.setStyles()`

Exactly four global knobs, nothing more:

```ts
interface IStyleSettings {
  fontFamily: string;   // free string
  fontSize: number;
  tailFontSize: number;
  lineHeight: number;
}
```

Type: `NetscriptDefinitions.d.ts:11198`. Related: `ns.ui.getStyles()`, `ns.ui.resetStyles()`.

### Full `ns.ui` function list

| Function | Effect |
|---|---|
| `openTail(fn?, host?, ...args)` | Open a script's tail/log window |
| `closeTail(pid?)` | Close tail window |
| `renderTail(pid?)` | Force immediate re-render of a tail |
| `moveTail(x, y, pid?)` | Move tail (screen-space px) |
| `resizeTail(width, height, pid?)` | Resize tail (min 150×30) |
| `setTailTitle(title, pid?)` | Set title — **accepts `string \| ReactNode`** |
| `setTailFontSize(pixel?, fn?, host?, ...args)` | Override tail font size |
| `setTailMinimized(minimized, pid?)` | Minimize / expand tail |
| `windowSize()` | Returns `[window.innerWidth, window.innerHeight]` |
| `getTheme()` / `setTheme()` / `resetTheme()` | Read / apply / reset color theme |
| `getStyles()` / `setStyles()` / `resetStyles()` | Read / apply / reset typography |
| `getGameInfo()` | version / versionNumber / commit / platform |
| `clearTerminal()` | Clear the terminal |
| `openCodeEditor(files?, editorOptions?)` | Open files in Monaco editor |
| `alias()` / `unalias()` / `getAllAliases()` | Manage terminal aliases |
| `renderPage(node)` | **Render an arbitrary ReactNode as the entire main content page** |

---

## Window layout — yes, for tail/log windows

The one place the game gives real, blessed window control. For any script's tail (log) window:

- `openTail()` / `closeTail()` / `setTailMinimized()`
- `moveTail(x, y)` — absolute screen-space pixels
- `resizeTail(w, h)` — min 150×30
- `setTailFontSize()`
- `setTailTitle()` — **accepts a React node**, not just a string
- `renderTail()` — force a re-render

Tail state is per-running-script (`LogBoxProperties` in `src/ui/React/LogBoxManager.tsx:43`): `x, y, width, height, fontSize, minimized`. So you can script tail-window layout: grid them, snap them, size-to-content, etc.

To render **custom React content inside a tail**: call `ns.printRaw(<Component/>)` (prints to that script's log) plus `ns.ui.openTail()` to show it.

**Limit:** no API to create *new* draggable windows that aren't a running script's tail. There is no `createWindow()`.

---

## Panel style & layout — API says no, the realm says yes

**Through the API:** the game's main panels (Stats, Servers, Hacknet, etc.) are not individually styleable or rearrangeable. No "move this panel" / "restyle this panel" function. The one big lever is `ns.ui.renderPage(node)` (`UserInterface.ts:278`) — it hands you the **entire main content area** to render arbitrary React into. You can replace the whole page with your own layout, but you can't surgically restyle the game's existing panels through the API.

**Outside the API (direct DOM):** this is where "purely from scripts" gets powerful. Because `src/index.tsx:15` does:

```ts
globalThis.React = React;
globalThis.ReactDOM = ReactDOM;
```

…and `document` / `window` are just present, scripts can:

- **Inject a `<style>` tag** into `document.head` and restyle *anything* — panels included — via CSS. Bypasses the theme schema entirely.
- **`ReactDOM.render()` your own components** into a `<div>` appended to `document.body` — i.e. build your own draggable, floating panels from scratch, styled however you like.
- **Query and mutate existing game DOM nodes** directly.

The only guardrail on raw React content (`ns.printRaw`, `ns.tprintRaw`, `renderPage`, React-node tail titles) is a crash-catching error boundary (`CustomBoundary`, `NetscriptFunctions.ts:915`). There is **no sanitization** — arbitrary elements, event handlers, inline styles, and components render as-is.

---

## Summary matrix

| Goal | Via `ns.ui` API | Via DOM/React (still just scripts) |
|---|---|---|
| **Layout of windows** | Full control of tail windows (move/resize/minimize/title). No new window types. | Build unlimited custom draggable windows. |
| **Style of panels** | No per-panel styling; global theme colors + 4 font settings only. | Inject CSS → restyle any panel arbitrarily. |
| **Layout of panels** | No. Only `renderPage` to take over the whole main area. | Re-parent / hide / rearrange DOM nodes, or render your own layout. |

**Bottom line:** the schema-locked API is deliberately narrow (colors + fonts + tail windows), but the escape hatch is total. Scripts share the game's realm with unrestricted `document` / `window` / `React` / `ReactDOM` access, so you can do essentially anything a browser userscript could — custom panels, custom CSS, custom windows — without touching source.

**Caveat:** DOM manipulation is unsupported territory. You're reaching into internal game DOM that can change between versions, so it's brittle. Prefer the API where it covers the need; reach for direct DOM only for what the API can't do.

---

## Practical building blocks

Reliable, API-only:
- Recolor UI: `ns.ui.setTheme({ ... })`
- Global fonts: `ns.ui.setStyles({ fontFamily, fontSize, tailFontSize, lineHeight })`
- Rich tail dashboards: `ns.printRaw(<jsx/>)` + `ns.ui.openTail()` + `moveTail`/`resizeTail`/`setTailTitle`
- Full custom page: `ns.ui.renderPage(<jsx/>)`

Direct-DOM (brittle, powerful):
- Global CSS override: create a `<style id="my-scripts-css">`, append to `document.head`, set `.textContent`. Remove the old one first on re-run so it's idempotent.
- Custom floating panel: append a `<div>` to `document.body`, `ReactDOM.render()` your component (with your own drag handling or a draggable lib), and tear it down on script exit (`ns.atExit(...)`).
- Restyle existing panels: query nodes under the game root and mutate them, or better, target them with injected CSS selectors so the game's own re-renders don't wipe your changes.

`React` and `ReactDOM` are available as globals inside scripts — no import needed. JSX requires the `.jsx`/`.tsx`-aware toolchain the game's editor provides, or use `React.createElement` directly in plain `.js`.
