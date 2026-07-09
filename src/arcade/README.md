# New Tokyo Arcade — user-space package

Zork I–III as ordinary Bitburner scripts. It's a user-space repackaging of the
arcade built into this player's Bitburner fork (`src/Arcade/Zork`): the same
Parchment ZVM interpreter, the same Microsoft open-source story files, the same
localStorage saves — running from synced scripts instead of the game source.

## Playing

Fully self-contained. It builds to `out/` and syncs to the game like every
other script in this repo — no download, no install, no CDN.

```
run arcade/arcade.js
```

That opens a window (this script's tail), shows a cabinet menu, and plays the
Zork you pick. Type `save` / `restore` in-game to keep progress (stored in
localStorage under `zork.<game>.<usage>.<slot>`).

## What's in the package

| File | Role |
| --- | --- |
| `arcade/arcade.js` | Entry point — opens the window, decodes assets, renders the cabinet |
| `arcade/games.js` | Game list + bundled story data (imports the base64 asset modules) |
| `arcade/cabinet.js` | Menu + terminal UI, built with `React.createElement` (no JSX/MUI) |
| `arcade/session.js` | Wires ZVM + Glk + display adapter per game |
| `arcade/glkote.js` | GlkOte-protocol → React-state display adapter (ported verbatim) |
| `arcade/dialog.js` | localStorage save layer |
| `arcade/lib/realm.js` | RAM-free realm access; inline-injects vendor JS; base64 decode |
| `arcade/vendor/glkapi.js`, `zvm.js` | Parchment libraries (vendored; injected as `<script>`) |
| `arcade/assets/zork{1,2,3}.js` | Base64 story files (generated, imported, decoded at runtime) |

## How it works without a bundler

This repo builds with `tsc` only. Two facts make that fine:

- The vendor libraries aren't ES modules. `zvm.js` is a UMD bundle that assigns
  `window.ZVM`; `glkapi.js` is a classic script whose top-level `var GlkClass`
  becomes a `window` global. They can't be `import`ed (an ESM import would scope
  those vars to the module, not the window), so they're vendored as `.js` — tsc
  copies them to `out/` via `allowJs`, they sync in-game, and `arcade.js` reads
  their text and injects it as an inline `<script>` that runs and sets the
  globals.
- The `.z3` story files are binary, which the tsc → `out` → filesync pipeline
  can't carry. So each is committed as a base64 string constant in a generated
  `arcade/assets/*.ts` module, imported into the build graph, and decoded to a
  `Uint8Array` at launch.

`document` / `window` are reached through `eval("...")` so the 25 GB
static-RAM charge for those identifiers never applies (`arcade/lib/realm.js`).

## Regenerating the story assets (maintainer)

The `arcade/assets/zork{1,2,3}.ts` modules are generated and committed. Only
re-run this if the source `.z3` files change:

```
node scripts/gen-arcade-assets.mjs [pathToGameSrcZork]
```

Default game-source path is `c:/git/bitburner/src/Arcade/Zork`. The vendor
`.js` files under `arcade/vendor/` are copied from that same source; refresh
them by hand if you update the Parchment libraries.

## Licensing

The vendor libraries and story files carry their own licenses — see
`src/Arcade/Zork/LICENSE.md` in the game source. The ZVM/GlkOte code is MIT
(Parchment); the Zork story files are Microsoft's 2025 open-source release.
