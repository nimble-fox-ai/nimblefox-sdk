# Changelog

All notable changes to the Nimble Fox SDK are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and every package shares one version, following
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.0.0] - 2026-12-09

The first open-source release. Version 2.0.0 continues the numbering of the multiplayer SDK that Nimble Fox
already served to games.

### Added

- `@nimblefox/sdk` on npm, with entry points for multiplayer (`mp`, `room`, `net`, `time`, `lockstep`), players,
  saves and achievements (`player`, `saves`, `data`, `achievements`), leaderboards (`leaderboards`), the store
  (`store`) and the ready signal (`loaded`), and drop-in browser files (`nimblefox.js`, `nimble-multiplayer.js`,
  `nimble-player.js`) for games without a bundler.
- `NimbleFox.Multiplayer` on NuGet: the multiplayer core in C#.
- The Unity packages `com.nimblefox.multiplayer` and `com.nimblefox.purchasing`.
- Shared protocol test vectors, JSON schemas for the game's manifest files, examples and guides, including a guide
  to converting an existing game.

[Unreleased]: https://github.com/nimble-fox-ai/nimblefox-sdk/compare/v2.0.0...HEAD
[2.0.0]: https://github.com/nimble-fox-ai/nimblefox-sdk/releases/tag/v2.0.0
