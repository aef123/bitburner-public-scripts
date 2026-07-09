# New Tokyo Arcade — user-space package

Zork I–III as a standalone, CDN-distributable Bitburner script package. It's a
user-space repackaging of the arcade built into this player's Bitburner fork
(`src/Arcade/Zork`): the same Parchment ZVM interpreter, the same Microsoft
open-source story files, the same localStorage saves — running from ordinary
in-game scripts instead of the game source.

## How a player installs it

The Sphyxis pattern: fetch a tiny bootstrapper, run it, done.

```
wget https://your.cdn/arcade/install.js arcade/install.js
run arcade/install.js
run arcade/arcade.js
```

`install.js` downloads **one** `collection.json` (~715 KB) and unpacks every
file to `home`. After that **nothing touches the network** — the interpreter,
the story files, and the saves are all local. `arcade/arcade.js` opens a window
(this script's tail), shows a cabinet menu, and plays the game you pick.

## What's in the package

| File | Role |
| --- | --- |
| `arcade/arcade.js` | Entry point — opens the window, reads local assets, renders the cabinet |
| `arcade/install.js` | Bootstrapper — wget the collection, unpack to home |
| `arcade/config.js` | `BASE_URL` (CDN) + in-game asset paths + game list |
| `arcade/cabinet.js` | Menu + terminal UI, built with `React.createElement` (no JSX/MUI) |
| `arcade/session.js` | Wires ZVM + Glk + display adapter per game |
| `arcade/glkote.js` | GlkOte-protocol → React-state display adapter (ported verbatim) |
| `arcade/dialog.js` | localStorage save layer (`zork.<game>.<usage>.<slot>`) |
| `arcade/lib/realm.js` | RAM-free realm access; inline-injects vendor JS; base64 decode |
| `arcade/vendor/glkapi.js`, `zvm.js` | Parchment libraries (unpacked, injected as `<script>`) |
| `arcade/games/zork{1,2,3}.z3.b64` | Base64 story files (unpacked, decoded at runtime) |

## How it works without a bundler

This repo builds with `tsc` only — no webpack. Two facts make that fine:

- The vendor libraries aren't ES modules. `zvm.js` is a UMD bundle that assigns
  `window.ZVM`; `glkapi.js` is a classic script whose top-level `var GlkClass`
  becomes a `window` global. So the arcade injects their source text as inline
  `<script>` tags (runs synchronously) and reads the globals back — no import.
- The `.z3` story files are binary, which Bitburner text files can't hold, so
  they travel as base64 in the collection and decode to a `Uint8Array` at load.

Everything reaches `document`/`window` through `eval("...")` so the 25 GB
static-RAM charge for those identifiers never applies (`arcade/lib/realm.js`).

## Building / packaging (maintainer)

```
npx tsc -p tsconfig.json            # compile glue → out/arcade
node scripts/pack-arcade.mjs        # assemble dist/arcade/{collection.json,install.js}
```

`pack-arcade.mjs` reads the compiled glue from `out/arcade`, the vendor JS and
`.z3` story files from the game source (`c:/git/bitburner/src/Arcade/Zork` by
default — pass another path as arg 1), base64s the stories, and writes the
collection. Set `BASE_URL` in `arcade/config.ts` **before** building so the
bundled `install.js` points at your host, then upload `dist/arcade/` so
`<BASE_URL>/collection.json` and `<BASE_URL>/install.js` resolve.

## Licensing

The vendor libraries and story files carry their own licenses — see
`src/Arcade/Zork/LICENSE.md` in the game source. The ZVM/GlkOte code is MIT
(Parchment); the Zork story files are Microsoft's 2025 open-source release.
