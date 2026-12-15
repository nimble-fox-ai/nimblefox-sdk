# Changelog

All notable changes to the Nimble Fox SDK are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and every package shares one version, following
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Player services (the player, per-player data, achievements) are on for every game on Nimble Fox that declares
  them, no longer a preview, and Unity WebGL builds get them and leaderboards through `com.nimblefox.platform`.
  `NimbleFoxSaves` for Unity is still coming.

## [2.1.0] - 2026-12-15

Every engine that builds for the web uses the same SDK: Godot gets an addon, Unity a platform package, and both
call the JavaScript SDK through a JSON bridge, so the page protocols have one implementation.

### Added

- The Godot 4.4+ addon (`packages/godot/addons/nimblefox`, and `nimblefox-godot-<version>.zip` on each release):
  multiplayer, the store, leaderboards, saves, the player, data, achievements and the ready signal for web exports,
  through the `NimbleFox` autoload. With a [guide](docs/godot.md) and a [quickstart](examples/godot-quickstart).
- The Unity package `com.nimblefox.platform`: `NimbleFoxPlayer`, `NimbleFoxSaves`, `NimbleFoxData`,
  `NimbleFoxAchievements`, `NimbleFoxLeaderboards` and `NimbleFoxGame` for WebGL builds.
- The engine bridge (`src/bridge.ts`) and two classic-script builds that carry it, `nimblefox.global.js` and
  `nimblefox-services.global.js`. `NimbleFoxBridge.poll()` serves engines that JavaScript can't call back
  (GameMaker, Emscripten without callbacks). Each release carries `nimblefox.global.js`.
- [Any engine](docs/engines.md): the bridge's protocol and recipes for C and C++ (Emscripten), Rust, GameMaker and
  the JavaScript engines. CI builds the JavaScript, C, Rust and Godot (4.4 and 4.7) recipes with their real
  toolchains and plays each in Chromium, framed as on Nimble Fox (`tests/engines/`).
- Spectator actions: `mp.watchRoom` / `Mp.WatchRoomAsync`, `room.sendAction` / `Room.SendAction`, the host's
  `muteSpectator`, `unmuteSpectator` and `dropSpectator`, and the `action` event.
- The `world_ending` and `world_ending_cancelled` room events of a persistent world.

### Changed

- Unity multiplayer works for uploaded WebGL builds: the docs said it didn't.

## [2.0.0] - 2026-12-09

The first open-source release. Version 2.0.0 continues the numbering of the multiplayer SDK that Nimble Fox
already served to games.

### Added

- `@nimblefox/sdk` on npm, with entry points for multiplayer (`mp`, `room`, `net`, `time`, `lockstep`), players,
  saves and achievements (`player`, `saves`, `data`, `achievements`), leaderboards (`leaderboards`), the store
  (`store`) and the ready signal (`loaded`), and drop-in browser files (`nimblefox.js`, `nimble-multiplayer.js`,
  `nimble-player.js`) for games without a bundler.
- `NimbleFox.Multiplayer`, the multiplayer core in C#, as a `.nupkg` on the GitHub release.
- The Unity packages `com.nimblefox.multiplayer` and `com.nimblefox.purchasing`.
- Shared protocol test vectors, JSON schemas for the game's manifest files, examples and guides, including a guide
  to converting an existing game.

[Unreleased]: https://github.com/nimble-fox-ai/nimblefox-sdk/compare/v2.1.0...HEAD
[2.1.0]: https://github.com/nimble-fox-ai/nimblefox-sdk/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/nimble-fox-ai/nimblefox-sdk/releases/tag/v2.0.0
