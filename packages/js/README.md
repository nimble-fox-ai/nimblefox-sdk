# @nimblefox/sdk

The Nimble Fox SDK for web games: multiplayer rooms, hosted leaderboards, cloud saves, players and achievements, and
in-game purchases on [Nimble Fox](https://nimblefox.ai). No server code, no tokens in your game, and every call also
works outside Nimble Fox, so your game stays playable anywhere.

```sh
npm install @nimblefox/sdk
```

## Entry points

| Import | What it has |
| --- | --- |
| `@nimblefox/sdk` | Everything below, from one import |
| `@nimblefox/sdk/multiplayer` | `mp`, `room`, `lockstep`, `time`, `NimbleError`, `ERROR_CODES`, `LIMITS`, `Interpolator`, `NetPredictor`, `NFixed` and more |
| `@nimblefox/sdk/player` | `player`, `saves`, `data`, `achievements`, `NimblePlayerError` |
| `@nimblefox/sdk/leaderboards` | `leaderboards`, `LeaderboardError` |
| `@nimblefox/sdk/store` | `store` |
| `@nimblefox/sdk/loaded` | `loaded()`, `isFramed()` |

Each part is a self-contained ES module with its typings. The package has no dependencies.

**Without a bundler**, copy one of these files from `dist/` next to your `index.html` and import it with a relative
path. Each is one ES module with no imports:

- `nimblefox.js`: everything.
- `nimble-multiplayer.js`: the multiplayer part.
- `nimble-player.js`: players, saves, data and achievements.

```html
<script type="module">
  import { loaded, leaderboards } from "./nimblefox.js";
</script>
```

The files are also on jsDelivr, such as `https://cdn.jsdelivr.net/npm/@nimblefox/sdk@2/dist/nimblefox.js`. Ship
the file inside your build: a published game can load only its own files.

## Examples

The ready signal: Nimble Fox lets clicks and keys into the game once it is called. It sends once per page.

```ts
import { loaded } from "@nimblefox/sdk/loaded";
showTitleScreen();
loaded();
```

Saves:

```ts
import { saves } from "@nimblefox/sdk/player";
const progress = (await saves.load<{ level: number }>()) ?? { level: 1 };
saves.save({ level: progress.level + 1 });
```

Leaderboards, declared in `nimblefox.json`:

```ts
import { leaderboards } from "@nimblefox/sdk/leaderboards";
const { rank, isBest } = await leaderboards.submit("best", 4200);
const { entries, me } = await leaderboards.get("best", { scope: "global", count: 10 });
```

Multiplayer, with modes in `multiplayer.json`:

```ts
import { mp, room } from "@nimblefox/sdk/multiplayer";

room.on("ready", () => console.log("players:", room.players.length));
room.on("event", ({ type, from, data }) => console.log(type, from, data));

const session = await mp.init();
if (session.available) await mp.quickPlay({ mode: "arena" });
else playAlone();
```

## Documentation

- [Getting started](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/getting-started.md)
- [Converting an existing game](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/porting.md)
- [Multiplayer](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/multiplayer.md),
  [Leaderboards](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/leaderboards.md),
  [Saves](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/saves.md),
  [Players and achievements](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/players-and-achievements.md),
  [In-game purchases](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/store.md)
- [Hosting rules](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/hosting.md),
  [Publishing](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/publishing.md),
  [Errors](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/errors.md)

## License

MIT, © Nimble Fox Oy.
