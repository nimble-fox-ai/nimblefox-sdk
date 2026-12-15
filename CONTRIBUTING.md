# Contributing

Thanks for helping make the Nimble Fox SDK better. Bug reports, fixes, docs and examples are all welcome.

## Before you start

- **Bugs:** open an issue with the version, your engine or framework, and the smallest steps that show the problem.
- **Features and API changes:** open an issue first, so we can agree on the shape before you write code. The SDK
  talks to the Nimble Fox service, so some changes need the service to change too.
- **Security problems:** don't open an issue; follow [SECURITY.md](SECURITY.md).

## Setting up

You need Node.js 22.18 or newer (24 is what CI uses as well). For the C# packages you also need the .NET 10 SDK.

```sh
git clone https://github.com/nimble-fox-ai/nimblefox-sdk.git
cd nimblefox-sdk
npm ci
npm run build   # builds packages/js/dist
npm test        # the JavaScript tests
npm run check   # versions agree, the Unity copy of the C# core is in sync, types check
```

C# tests:

```sh
dotnet test packages/csharp/tests
dotnet test packages/csharp/tests-json
dotnet test packages/csharp/tests-mp
```

The Unity package's WebGL bridge has tests that run in Node:

```sh
node --test 'packages/unity/com.nimblefox.multiplayer/Tests~/'*.test.ts
```

Its EditMode tests (`Tests/EditMode`) run in the Unity Editor's Test Runner.

The engine recipes of [Any engine](docs/engines.md) have smoke games in `tests/engines/`: each folder's `build.sh`
builds one with its engine's toolchain (Emscripten, Rust with `wasm-bindgen-cli`, Godot), and
`node tests/engines/run.mjs c/build rust/build …` plays them in Chromium (`npx playwright install chromium`). CI's
Engines job runs them all, so you need a toolchain only for the engine you change.

## How the repository fits together

| Folder | What it is |
|---|---|
| `packages/js` | `@nimblefox/sdk` on npm: multiplayer, players, saves, leaderboards, store and the ready signal. |
| `packages/csharp` | `NimbleFox.Multiplayer`, a `.nupkg` on each GitHub release: the multiplayer core in C#. |
| `packages/unity/com.nimblefox.multiplayer` | The Unity package. `Runtime/Core` is a copy of `packages/csharp/src`. |
| `packages/unity/com.nimblefox.purchasing` | In-game purchases for Unity WebGL games. |
| `protocol/` | Test vectors that both SDKs run, so they speak the protocol alike. |
| `schemas/` | JSON schemas for `nimblefox.json`, `multiplayer.json` and `nimblefox-store.json`. |
| `examples/` | Small games that use the SDK. |
| `docs/` | The guides. |

Some rules that keep it consistent:

- **Change the C# core in `packages/csharp/src` only**, then run `node scripts/sync-unity-core.mjs` to copy it into
  the Unity package. `npm run check` fails while the copies differ.
- **The JavaScript and C# SDKs share one API.** A change to one usually needs the same change to the other, and to
  `protocol/vectors/mp-surface.json`, which lists every name in both.
- **The vectors are the protocol.** Don't change a vector to make a test pass; open an issue if you think one is
  wrong.
- **No runtime dependencies.** The packages ship as single files a game can include as they are.
- **Comments say why**, not what the next line does.

## Pull requests

1. Fork the repository and make a branch from `main`.
2. Keep each pull request to one change, with tests for new behaviour.
3. Run `npm test`, `npm run check` and, when you touched C#, the `dotnet test` commands above.
4. Add a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) when users would notice the change.
5. Open the pull request and fill in the template. CI must pass before a maintainer reviews it.

By contributing, you agree that your contribution is licensed under the [MIT License](LICENSE).

## Versions and releases

All packages share one version, following [Semantic Versioning](https://semver.org): a breaking change to any
public API raises the major version. Maintainers release:

1. `npm run version:set -- 2.1.0` sets the version in every package.
2. Move the `## [Unreleased]` notes in CHANGELOG.md under `## [2.1.0] - <date>`.
3. Merge that to `main`, then push the tag: `git tag v2.1.0 && git push origin v2.1.0`.

The release workflow checks that the tag matches every package's version, runs the tests, publishes the npm package
through npm's trusted publishing (no token; a version already on npm is skipped) and the NuGet one once a
`NUGET_API_KEY` is set, and creates the GitHub release. Unity users install a version by its tag.
