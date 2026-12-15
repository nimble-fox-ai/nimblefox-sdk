# Nimble Fox SDK documentation

Start with [Getting started](getting-started.md). To bring a game you already have, read
[Converting an existing game](porting.md).

## Guides

| Page | What it covers |
| --- | --- |
| [Getting started](getting-started.md) | From nothing to a play link, with a leaderboard and saves |
| [Converting an existing game](porting.md) | A step-by-step procedure, for you or your coding agent, with a mapping table and a checklist |
| [Publishing](publishing.md) | `npx nimblefox dev`, `test` and `deploy`, and `nimblefox.json` |
| [Hosting rules](hosting.md) | The sandbox, the ready signal, file types and size limits |

## Features

| Page | What it covers |
| --- | --- |
| [Multiplayer](multiplayer.md) | Rooms, invites, lobbies, matches, shared state, turns, lockstep and persistent servers |
| [Leaderboards](leaderboards.md) | Declaring boards, sending scores, reading boards |
| [Saves](saves.md) | The `saves` module, `localStorage`, the `nf:save` messages and Unity `PlayerPrefs` |
| [Players and achievements](players-and-achievements.md) | Who is playing, sign-in, per-player data and achievements (preview) |
| [In-game purchases](store.md) | `nimblefox-store.json` and the `store` module (preview) |
| [Errors](errors.md) | Every error code, and which ones to retry |

## Engines and languages

| Page | What it covers |
| --- | --- |
| [Unity](unity.md) | The Unity packages, what works for Unity WebGL today, and publishing a Unity build |
| [Any engine](engines.md) | The engine bridge for any engine that exports to the web, with the protocol and a recipe per engine |
| [Godot](godot.md) | The Godot addon for web exports: setup, calls, rooms, saves and publishing |
| [C#](csharp.md) | The `NimbleFox.Multiplayer` .NET package and its names |

## Examples and schemas

- [Examples](../examples): [leaderboard and saves](../examples/leaderboard-and-saves),
  [multiplayer quickstart](../examples/quickstart-multiplayer) and [turn-based cards](../examples/turn-based-cards)
- [JSON Schemas](../schemas/README.md) for `nimblefox.json`, `multiplayer.json` and `nimblefox-store.json`, so
  editors complete and check them

## Packages

- [`@nimblefox/sdk`](../packages/js/README.md) on npm
- [`NimbleFox.Multiplayer`](../packages/csharp/README.md), the .NET package
- [`com.nimblefox.multiplayer`](../packages/unity/com.nimblefox.multiplayer/README.md) and
  [`com.nimblefox.purchasing`](../packages/unity/com.nimblefox.purchasing/README.md) for Unity
