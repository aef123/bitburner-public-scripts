# Documentation

## Libraries

Reusable pieces. Import them into your own scripts.

| | |
|---|---|
| [logging.md](logging.md) | `ILogger`, `Logger`, `RemoteLogger`: one interface, several destinations |
| [otel.md](otel.md) | OpenTelemetry logs, metrics and traces at zero script RAM |
| [coordination.md](coordination.md) | Netscript ports, mutexes, runtime feature flags, script running |
| [network.md](network.md) | Walking the server network |
| [ui-toolkit.md](ui-toolkit.md) | Mounting real React windows into the running game |
| [bitwire-game-api.md](bitwire-game-api.md) | BitWire: the whole `ns` API over JSON-RPC |
| [bitwire-sdk.md](bitwire-sdk.md) | BitWire: the typed Node client |

## Scripts

Things you run.

| | |
|---|---|
| [scripts.md](scripts.md) | `solve-contracts`, `metric-scraper`, `remoteLoggerReceiver`, BitWire, the arcade |
| [scripts-ui.md](scripts-ui.md) | In-game windows: `ui/palette`, `factions`, `ui/augs` |
| [`src/arcade/README.md`](../src/arcade/README.md) | Zork I–III, in-game, self-contained |

## Examples

| | |
|---|---|
| [`examples/bitwire-dashboard`](../examples/bitwire-dashboard) | A live terminal dashboard driven over BitWire |

## Where to start

**To write your own scripts:** read [logging.md](logging.md) and
[coordination.md](coordination.md). Those two libraries are used everywhere.

**To drive the game from outside:** read [bitwire-game-api.md](bitwire-game-api.md), then
[`examples/bitwire-dashboard`](../examples/bitwire-dashboard).

**To build an in-game window:** read [ui-toolkit.md](ui-toolkit.md) before writing any code. Two of
its rules fail in ways that are hard to diagnose from the symptom.

**To run something without setup:** see [scripts.md](scripts.md). `solve-contracts.js` runs on a
stock game and needs no configuration.

## Design specs

`docs/superpowers/specs/` holds design documents for individual features. They record why things
are the way they are; the pages above are the reference.
