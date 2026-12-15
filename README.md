# Nimble Fox SDK

[![CI](https://github.com/nimble-fox-ai/nimblefox-sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/nimble-fox-ai/nimblefox-sdk/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@nimblefox/sdk.svg)](https://www.npmjs.com/package/@nimblefox/sdk)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

The Nimble Fox SDK lets your game use the [Nimble Fox](https://nimblefox.ai) platform: real-time multiplayer
without a server, hosted leaderboards, cloud saves, players and achievements, and in-game purchases. Use it to make
a new game for Nimble Fox, or to convert a game you already have.

Your game runs on Nimble Fox in a sandboxed frame. The page around it holds the player's session and talks to
Nimble Fox's services. The SDK is the game's side of that conversation: plain function calls that send messages to
the page. Your game never holds a token, opens a socket or runs server code.

Every call also works outside Nimble Fox. On a plain local page the SDK runs locally or tells you the service isn't
available, so your game stays playable anywhere.

## Install

**npm**, for games with a bundler (Vite, webpack, Parcel, esbuild):

```sh
npm install @nimblefox/sdk
```

**One file**, for games without a bundler. Copy `nimblefox.js` (an ES module with no imports) next to your
`index.html` and import it with a relative path:

```html
<script type="module">
  import { loaded } from "./nimblefox.js";
  loaded();
</script>
```

Get the file from `node_modules/@nimblefox/sdk/dist/`, or download it from
`https://cdn.jsdelivr.net/npm/@nimblefox/sdk@2/dist/nimblefox.js`. Ship the file inside your build: a game on
Nimble Fox can load only its own files, so a `<script>` that points at a CDN works locally but not once published.

**C#**, for the multiplayer core outside Unity (.NET Standard 2.1). Download `NimbleFox.Multiplayer.<version>.nupkg` from the [GitHub release](https://github.com/nimble-fox-ai/nimblefox-sdk/releases)
into a folder named `packages`, then add it from there (it isn't on nuget.org yet):

```sh
dotnet add package NimbleFox.Multiplayer --source ./packages
```

**Unity** (Package Manager, *Add package from git URL*):

```
https://github.com/nimble-fox-ai/nimblefox-sdk.git?path=packages/unity/com.nimblefox.multiplayer#v2.1.0
https://github.com/nimble-fox-ai/nimblefox-sdk.git?path=packages/unity/com.nimblefox.purchasing#v2.1.0
https://github.com/nimble-fox-ai/nimblefox-sdk.git?path=packages/unity/com.nimblefox.platform#v2.1.0
```

**Godot 4.4+** (web exports): copy [`packages/godot/addons/nimblefox`](packages/godot/addons/nimblefox) into your
project's `addons/` and enable **Nimble Fox** in *Project Settings → Plugins*. See [Godot](docs/godot.md).

## Quickstart

```ts
import { loaded, leaderboards, saves } from "@nimblefox/sdk";

type Progress = { level: number; best: number };
const progress = (await saves.load<Progress>()) ?? { level: 1, best: 0 }; // the player's save, or null the first time
showTitleScreen(progress);
loaded(); // the first screen can be played: Nimble Fox lets clicks and keys in

async function onGameOver(score: number) {
  saves.save({ ...progress, best: Math.max(progress.best, score) });
  await leaderboards.submit("best", score).catch(() => {}); // no board here: play on
}
```

Declare the board in `nimblefox.json` next to `index.html`, then try it locally and publish it:

```json
{ "format": 1, "runtime": "html5", "social": { "leaderboards": [{ "id": "best", "order": "desc", "bounds": { "min": 0, "max": 1000000 } }] } }
```

```sh
npx nimblefox dev      # play it locally inside a stand-in for Nimble Fox's player
npx nimblefox test     # check it in headless Chrome at phone and desktop sizes
npx nimblefox deploy   # upload, release and print the play link
```

[Getting started](docs/getting-started.md) walks through it.

## What works where

| Feature | HTML5 (any web engine) | Godot web export | Unity WebGL upload | Native desktop builds |
| --- | --- | --- | --- | --- |
| Ready signal | Yes | Yes | Yes | Coming |
| Multiplayer | Yes | Yes | Yes | Coming |
| In-game purchases | Preview, on request | Preview, on request | Preview, on request | Coming |
| Leaderboards | Yes | Yes | Coming | Coming |
| Saves | Yes | Yes | Yes (PlayerPrefs); `NimbleFoxSaves` coming | Coming |
| Players, cloud data, achievements | Preview | Preview | Coming | Coming |
| DRM | Coming | Coming | Coming | Coming |

- **HTML5** means any game that runs in a browser from an `index.html`: plain JavaScript, Phaser, Three.js, PixiJS,
  Babylon.js, Construct, GDevelop and others. Engines that compile to the web from another language (C and C++
  through Emscripten, Rust, GameMaker) use the [engine bridge](docs/engines.md): one script
  and five text functions.
- **Godot** 4.4+ web exports with threads off use the [addon](docs/godot.md): it carries this SDK and calls it
  through `JavaScriptBridge`, so a Godot game gets everything an HTML5 game gets.
- **Unreal Engine** isn't supported: it has no web export.
- **Unity WebGL uploads** get multiplayer, the store, saves through `PlayerPrefs` and the ready signal today.
  Leaderboards, player services and `NimbleFoxSaves` (`com.nimblefox.platform`) work once Nimble Fox's next release
  lets Unity builds use them; until then their calls answer `NO_ANSWER`.
- **Player services** (sign-in, per-player cloud data, achievements) are in preview. Outside a page that serves
  them, the module falls back to local stand-ins, so your game still works.
- **In-game purchases** are in preview. Nimble Fox sets up the store for a game on request. Everywhere else every
  store call is refused with `unavailable`.

## Documentation

- [Getting started](docs/getting-started.md)
- [Converting an existing game](docs/porting.md)
- [Multiplayer](docs/multiplayer.md), [Leaderboards](docs/leaderboards.md), [Saves](docs/saves.md),
  [Players and achievements](docs/players-and-achievements.md), [In-game purchases](docs/store.md)
- [Hosting rules](docs/hosting.md), [Publishing](docs/publishing.md), [Errors](docs/errors.md)
- [Unity](docs/unity.md), [Godot](docs/godot.md), [C#](docs/csharp.md)

The [docs index](docs/README.md) lists everything. Coding agents can start from [llms.txt](llms.txt).

## Converting an existing game

Point your coding agent at [docs/porting.md](docs/porting.md). It is a step-by-step procedure: list the game's
online services, put each behind an interface, map Steamworks, Epic Online Services, Photon, Mirror, Netcode,
Firebase, PlayFab, PlayerPrefs and `localStorage` features to SDK calls, remove network calls the sandbox blocks,
add the ready signal, then test and deploy. It ends with a checklist.

## Repository layout

| Path | What it is |
| --- | --- |
| `packages/js` | `@nimblefox/sdk` on npm: TypeScript sources, tests and the build that makes `dist/` |
| `packages/csharp` | `NimbleFox.Multiplayer`: the C# multiplayer core and its tests |
| `packages/unity/com.nimblefox.multiplayer` | Unity package: the C# core, the WebGL bridge, `NetTransform` and a sample |
| `packages/unity/com.nimblefox.purchasing` | Unity package: in-game purchases for Unity WebGL |
| `packages/unity/com.nimblefox.platform` | Unity package: player, saves, data, achievements and leaderboards for Unity WebGL |
| `packages/godot/addons/nimblefox` | Godot 4.4+ addon: the whole SDK for web exports |
| `examples/` | Small complete games: [leaderboard and saves](examples/leaderboard-and-saves), [multiplayer quickstart](examples/quickstart-multiplayer), [turn-based cards](examples/turn-based-cards), [Godot quickstart](examples/godot-quickstart) |
| `schemas/` | [JSON Schemas](schemas/README.md) for `nimblefox.json`, `multiplayer.json` and `nimblefox-store.json` |
| `protocol/` | Shared test vectors that both SDKs run, so they speak the protocol alike |
| `docs/` | The documentation |

To build and test the JavaScript package, use Node 22.18 or later:

```sh
npm install
npm run build   # makes packages/js/dist
npm test
```

## Contributing, security and license

- [Contributing](CONTRIBUTING.md). A change to the protocol vectors is a change to the protocol: open an issue first.
- [Security](SECURITY.md): report vulnerabilities privately, not in a public issue.
- [MIT License](LICENSE), © Nimble Fox Oy.
