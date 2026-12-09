# Publishing

The `nimblefox` command line tool checks, tests and publishes HTML5 games. It runs with `npx`, needs Node.js 20 or
later, and has no dependencies or install scripts. Its source is at
[github.com/nimble-fox-ai/cli](https://github.com/nimble-fox-ai/cli).

```sh
npx nimblefox dev      # play locally inside a stand-in for Nimble Fox's player
npx nimblefox test     # check the game in headless Chrome
npx nimblefox deploy   # upload, release and print the play link
```

Run the commands in your project folder. `npx nimblefox --help` lists every command, and
`npx nimblefox <command> --help` one command's flags.

## The build folder

`dev`, `test` and `deploy` work on the same build folder: `nimblefox.json`'s `build` when it names one, else `dist/`
when it has an `index.html` (or `build/` or `out/`, when `package.json` has a `build` script), else the project
folder itself. `deploy` also takes the folder as an argument or `--dir`. None of them builds the game: run your own
build first.

## nimblefox dev

Serves the game at `http://127.0.0.1:5170/` inside a stand-in for Nimble Fox's player, with the game on its own
origin and the same sandbox and Content Security Policy as on Nimble Fox. It answers saves and leaderboards in
memory for one local player. A build with `multiplayer.json` plays in rooms on your computer: each browser tab is a
player. An invalid `multiplayer.json` is refused with `MANIFEST_INVALID`.

| Flag | What it does |
| --- | --- |
| `--port <n>` | The player page's port (default 5170). Without multiplayer the game takes the next port |
| `--lan` | Also listen on the local network, with a link and QR code for phones |

## nimblefox test

Runs the game at 390×844 (touch) and 1280×800 in headless Chrome or Chromium. It fails (exit code 4) on a console
error, an uncaught exception, a failed request, a request to another host, or a file Nimble Fox would refuse. It
writes `.nimblefox/report.json` and a screenshot per size. A game whose code names `localStorage` is reloaded once
after it saves, to check the save survives. With `multiplayer.json`, copies of the game then play together in rooms
on your computer.

| Flag | What it does |
| --- | --- |
| `--seconds <n>` | How long each size runs, and the players play (default 5) |
| `--players <n>` | Players in a multiplayer game's check (default 2, or the first mode's `minPlayers`; 1 plays it alone) |
| `--no-chrome` | Check without Chrome: the files, and multiplayer in a stand-in browser |
| `--timeout <seconds>` | Time limit for the whole check |

It finds Chrome through `NIMBLEFOX_CHROME`, then `CHROME_BIN`, then the usual names on `PATH` and install folders.
Without Chrome it checks only the files and says so.

## nimblefox deploy

Checks the build, uploads it, releases it and prints the play link. The game's ID is kept in
`.nimblefox/state.json`, so running `deploy` again from the same folder releases a new version of the same game.
With no sign-in, and where Nimble Fox offers it, `deploy` makes an account for the game and prints a claim link, which
the game's person opens to keep it.

| Flag | What it does |
| --- | --- |
| `[dir]`, `--dir <folder>` | The build folder |
| `--title <text>` | The game's title. A new game's default: `nimblefox.json`'s `title`, else `index.html`'s `<title>`, else the folder's name |
| `--description <text>` | The game's description |
| `--visibility <v>` | `unlisted`, `public` or `private`. `public` asks for a listing in Explore; web games are reviewed first |
| `--qr` | Also print a QR code of the play link |
| `--skip-checks` | Upload without the local file checks |
| `--new-game` | Make a new game from this folder |
| `--same-game` | Keep updating this folder's game from a copy of its folder |
| `--multiplayer` | Turn online play on again after the game's owner turned it off |
| `--timeout <seconds>` | How long to wait for processing (default 600) |

A new game is unlisted: anyone with its link can play it, and it isn't listed in Explore until it passes Nimble
Fox's listing review.

## Other commands

| Command | What it does |
| --- | --- |
| `init [dir]` | Writes a starter: `index.html`, `src/main.js`, `nimblefox.json`, `AGENTS.md`, `CLAUDE.md`, `.gitignore`. `--multiplayer` writes one played together online; `--force` writes into a non-empty folder, never over a file |
| `login` | Signs in. `--device` approves a code on any device, with no browser on this computer |
| `logout`, `whoami` | Sign out; show the signed-in account |
| `token` | Prints a current access token, for your own calls to Nimble Fox's API |
| `claim` | Shows whether the account is claimed, and its claim link if not |
| `multiplayer status\|on\|off` | Shows whether the game plays online, or turns online play on or off. Off stays off over new releases until `on` |
| `feedback "<title>" --details <text>` | Reports a bug, a docs mistake or a missing feature to Nimble Fox (`--kind bug\|feedback\|docs\|feature_request\|security`) |

Every command takes `--json` (one JSON object on stdout), `--origin <url>` and `--help`.

## nimblefox.json

`nimblefox.json` holds the game's settings. With the CLI, keep it in the project folder: `deploy` adds it to the
build when the build has none. Without the CLI, put it next to `index.html`.

```json
{
  "format": 1,
  "runtime": "html5",
  "orientation": "landscape",
  "title": "Star Drift",
  "build": "dist",
  "social": { "leaderboards": [{ "id": "best", "order": "desc", "bounds": { "min": 0, "max": 1000000 } }] },
  "player": true,
  "achievements": [{ "id": "first-win", "title": "First win" }]
}
```

| Key | What it is |
| --- | --- |
| `format` | `1` |
| `runtime` | `"html5"` |
| `orientation` | `both` (default), `landscape` or `portrait`: how the game is shown on phones |
| `title` | A new game's title |
| `build` | The build folder, relative to the project |
| `origin` | The Nimble Fox site the CLI talks to, when it isn't the default. `--origin` and `NIMBLEFOX_ORIGIN` override it |
| `social` | `leaderboards`: the game's [leaderboards](leaderboards.md#declare-the-boards) |
| `player` | `true` turns on [player services](players-and-achievements.md) |
| `achievements` | The game's [achievements](players-and-achievements.md#turn-them-on), read only beside `"player": true` |

A `nimblefox.json` that isn't a JSON object, or whose `social` or `achievements` block breaks a rule, fails with
`MANIFEST_INVALID`, naming the file and field.

## Without the CLI

A person can also upload a build on [nimblefox.ai](https://nimblefox.ai). Agents can use Nimble Fox's creator API
and MCP server; see [nimblefox.ai/docs/agents](https://nimblefox.ai/docs/agents).
