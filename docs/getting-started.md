# Getting started

This guide takes a web game from nothing to a play link on Nimble Fox, with a leaderboard and saves. It takes a few
minutes. For a game you already have, read [Converting an existing game](porting.md) too.

## What you need

- Node.js 20 or later, for the `nimblefox` command line tool (`npx nimblefox`).
- Chrome or Chromium, for `npx nimblefox test`. Without one, `test` checks only the files.
- A game that runs in a browser from an `index.html`. Any engine that exports to the web works.

You may not need an account to start. Where Nimble Fox offers it, a `npx nimblefox deploy` with no sign-in makes an
account for the game and prints a claim link, which you open later to keep the game in your own account. Or sign in
first with `npx nimblefox login`.

## 1. Start a project

Use your own game, or write a starter:

```sh
npx nimblefox init my-game
cd my-game
```

`init` writes `index.html`, `src/main.js`, `nimblefox.json`, `AGENTS.md`, `CLAUDE.md` and `.gitignore`, and makes no
network calls. Add `--multiplayer` for a starter that two or more people play together online.

## 2. Add the SDK

With a bundler:

```sh
npm install @nimblefox/sdk
```

Without one, copy `node_modules/@nimblefox/sdk/dist/nimblefox.js` (or the file from
`https://cdn.jsdelivr.net/npm/@nimblefox/sdk@2/dist/nimblefox.js`) into your game's folder and import it with a
relative path, such as `./nimblefox.js`. Keep it in the build: the published game can't load files from other hosts.

## 3. Send the ready signal

On Nimble Fox your game's frame takes no clicks, keys or focus until the game says its first screen can be played.
Call `loaded()` once that screen shows:

```ts
import { loaded } from "@nimblefox/sdk";

showTitleScreen();
loaded();
```

Each signal counts as a play, so `loaded()` sends it only once per page, however often you call it. If your game has
a loading screen, or loads a save first, also add this tag to `index.html`, so Nimble Fox waits for your signal
instead of sending one for you about 3 seconds after the page loads:

```html
<meta name="nimble-loaded" content="manual">
```

## 4. Keep the player's progress

```ts
import { saves } from "@nimblefox/sdk";

type Save = { level: number; coins: number };
const save = (await saves.load<Save>()) ?? { level: 1, coins: 0 };
// …later, whenever something changes:
saves.save(save);
```

The save is kept on the player's device, and in their Nimble Fox account when they are signed in. See
[Saves](saves.md). A game that already uses `localStorage` may not need any change.

## 5. Add a leaderboard

Declare the board in `nimblefox.json`, next to `index.html` (or in the project folder when you use the CLI):

```json
{
  "format": 1,
  "runtime": "html5",
  "orientation": "both",
  "social": {
    "leaderboards": [{ "id": "best", "order": "desc", "bounds": { "min": 0, "max": 1000000 } }]
  }
}
```

Send scores and read the board:

```ts
import { leaderboards } from "@nimblefox/sdk";

const { rank, isBest } = await leaderboards.submit("best", 4200);
const { entries, me } = await leaderboards.get("best", { scope: "global", count: 10 });
```

Outside Nimble Fox these calls reject with a `LeaderboardError`, so catch them and play on. See
[Leaderboards](leaderboards.md).

## 6. Try it locally

```sh
npx nimblefox dev
```

`dev` serves the game at `http://127.0.0.1:5170/` inside a stand-in for Nimble Fox's player, with the same sandbox
and Content Security Policy. It answers saves and leaderboards in memory, and runs multiplayer rooms on your
computer: each browser tab is a player. Add `--lan` to play from a phone on the same network.

## 7. Check it

```sh
npx nimblefox test
```

`test` runs the game in headless Chrome at a phone's size (390×844, touch) and a desktop's (1280×800). It fails on a
console error, an uncaught exception, a failed request, a request to another host, or a file Nimble Fox would
refuse, and says how to fix each one.

## 8. Publish it

```sh
npx nimblefox deploy
```

`deploy` checks the build, uploads it, releases it and prints the play link. Run it again from the same folder to
release a new version of the same game. See [Publishing](publishing.md) for flags and `nimblefox.json`.

## Next

- [Multiplayer](multiplayer.md): rooms, invites and matches with no server code.
- [Hosting rules](hosting.md): what the sandbox allows, file types and size limits.
- [Players and achievements](players-and-achievements.md) and [In-game purchases](store.md), both in preview.
