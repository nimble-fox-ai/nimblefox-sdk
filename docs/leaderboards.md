# Leaderboards

Nimble Fox hosts your game's leaderboards. You write no server code: declare the boards in `nimblefox.json`, send
scores from the game, and read the boards back.

Leaderboards are available for HTML5 games. Uploaded Unity WebGL builds can't use them yet.

## Declare the boards

Put the boards in `nimblefox.json`, in its `social` block. With the CLI, that is the project's `nimblefox.json`,
which `deploy` adds to the build when the build has none. Without the CLI, put the file next to `index.html`.

```json
{
  "social": {
    "leaderboards": [
      { "id": "best", "order": "desc", "bounds": { "min": 0, "max": 1000000 } },
      { "id": "fastest", "order": "asc", "bounds": { "min": 1, "max": 3600 }, "format": "int" }
    ]
  }
}
```

| Key | Rule |
| --- | --- |
| `id` | 1 to 64 letters, digits, `_`, `:` or `-`. Unique. |
| `order` | `desc` when a higher score is better, `asc` when a lower one is. |
| `bounds` | `{min, max}`, finite numbers, `min` ≤ `max`. Scores outside them are refused. |
| `format` | Optional. `"int"` refuses scores that aren't whole numbers. |
| `perSecond` | Optional, a number ≥ 0. Refuses a score above `perSecond` times the seconds since the player's previous score on that board. Their first score isn't capped. |

A build declares at most 20 boards. A block that breaks a rule fails the upload with `MANIFEST_INVALID`, naming the
field.

## Send a score

```ts
import { leaderboards } from "@nimblefox/sdk/leaderboards";

const { rank, best, isBest } = await leaderboards.submit("best", 4200);
if (isBest) showNewBest(best, rank);
```

`leaderboards.submit(board, score, { meta? })` resolves `{rank, best, isBest}`: the player's rank, their best
score, and whether this score is their new best.

- `score` is a finite number within the board's bounds.
- `meta` is an optional JSON object of at most 1,024 bytes, kept with the player's best score and shown to others,
  such as `{ "level": 7, "car": "red" }`. Never put the player's ID or name in it: the board already keys each score
  by the player.
- A player sends one score per board every 10 seconds. More is refused with `RATE_LIMITED`.

Players don't have to sign in. A visitor's first score makes a guest player with a generated name; a member plays
as their account.

## Read a board

```ts
const { entries, me } = await leaderboards.get("best", { scope: "global", count: 10 });
for (const row of entries) addRow(row.rank, row.name, row.score, row.you);
if (me && !entries.some((row) => row.you)) addRow(me.rank, me.name, me.score, true);
```

`leaderboards.get(board, { scope?, count? })` resolves `{entries, me}`. Each entry is
`{rank, pid, name, score, meta, you}`; `me` is this player's own row, or `null` when they have no score on the board.

| `scope` | Rows |
| --- | --- |
| `global` (default) | The whole board, from the top |
| `around` | The part of the global board where this player is |
| `friends` | Members who follow each other |
| `week` | Each player's best of the last 7 days |
| `today` | Since 00:00 UTC |

`count` is a whole number from 1 to 100; it defaults to 10.

Show the board's `name` beside each score. It is the name the board shows for that player, so your game and the
board agree.

## When there is no board

Outside Nimble Fox, calls reject with a `LeaderboardError`, so your game can play on without the board:

- `UNAVAILABLE`: no page frames the game (a plain local page). The call rejects at once.
- `NO_ANSWER`: the game is in a frame, but nothing answered within 5 seconds.

```ts
import { leaderboards, LeaderboardError } from "@nimblefox/sdk/leaderboards";

try {
  await leaderboards.submit("best", score);
} catch (error) {
  if (error instanceof LeaderboardError && error.retryable) retryLater(error.retryAfterMs ?? 10_000);
  // otherwise: no board here, play on
}
```

A board ID that isn't 1 to 64 letters, digits, `_`, `:` or `-`, a score that isn't a finite number, a bad `scope`
or a `count` outside 1 to 100 rejects with a `TypeError` before anything is sent. A `meta` over 1,024 bytes rejects
with `TOO_LARGE`. [Errors](errors.md#leaderboards-leaderboarderror) lists every code.

`npx nimblefox dev` answers leaderboard calls locally, in memory, from the project's `nimblefox.json`.

## The messages

The SDK is a thin layer over two messages the game posts to the page that frames it, with
`parent.postMessage(message, "*")`. You can send them yourself from any engine:

| The game sends | Fields |
| --- | --- |
| `nf:social:submit` | `board`, `score`, optional `meta` |
| `nf:social:leaderboard` | `board`, `scope`, `count` |

Each message also carries `protocol: 1` and a new `requestId`. The page answers with an `nf:social:result` message
that has the same `requestId`: `{ok: true, data}`, or `{ok: false, code, retryAfterMs?}`. Accept answers only
when `event.source` is `parent`.
