# Errors

Every refusal in the SDK has a `code` and says whether a retry may help (`retryable`). Retry only a retryable code,
after `retryAfterMs` (or `retryAfter`) when the error has one, and never in a tight loop.

## Multiplayer: NimbleError

`mp` calls reject with a `NimbleError`; refusals inside a room come as `room.on("error", (error) => …)`.
`room.send` never throws: it returns `{ok: false, code}`. A `NimbleError` has `code`, `retryable`, `message`, and,
where the answer says, `retryAfterMs`, `reason`, `field` and `allowed`. `ERROR_CODES` maps every code to
`{retryable}`. The C# SDK throws a `NimbleException` with the same codes.

| Code | Retryable | Meaning |
| --- | --- | --- |
| `ROOM_NOT_FOUND` | No | No room has that code, or no server has that ID |
| `ROOM_FULL` | No | The room or server is full |
| `MODE_UNKNOWN` | No | `multiplayer.json` has no such mode |
| `VERSION_MISMATCH` | No | The room runs another version of the game |
| `ALREADY_IN_ROOM` | No | A seating call is still pending for this player |
| `SIGN_IN_REQUIRED` | No | The call needs a signed-in player, as `mp.joinServer` does |
| `KICKED` | No | The player was removed from that room |
| `NO_REGION` | Yes | No region could take the room right now |
| `GAME_BUDGET` | No | Online play for this game is paused for now |
| `HOST_ONLY` | No | Only the room's host may do that |
| `NOT_ALLOWED` | No | Not allowed now; `reason` says why, such as `one-open-room`, `declined` or `identity-changed` |
| `NOT_IN_ROOM` | No | The player (or the player named) isn't in the room |
| `MULTIPLAYER_OFF` | No | No online play here: `mp.init()` answered `available: false` |
| `ROOM_STARTED` | No | The match has already started |
| `BAD_REQUEST` | No | An argument can't be right; the SDK refuses it without asking |
| `BAD_META` | No | A room meta value was refused; `field` names it |
| `TOO_LARGE` | No | Over a size limit, such as 16 KiB a message or 1 KiB of a player's state |
| `STATE_FULL` | No | A persistent server's shared state would pass 30 KiB |
| `UNSUPPORTED` | No | Not served here; `allowed` lists what is |
| `RATE_LIMITED` | Yes | Too many calls or messages; wait `retryAfterMs` |
| `BACKPRESSURE` | Yes | Too much is queued to send |
| `ACCOUNT_EGRESS` | Yes | The player has used a lot of online play for now |
| `NETWORK` | Yes | The connection failed |
| `TIMEOUT` | Yes | No answer to an `mp` call within 30 s |
| `SERVER_ERROR` | Yes | Something failed on Nimble Fox's side |
| `SERVER_ASLEEP_RETRY` | Yes | A persistent server is waking (`reason` `waking`) or updating (`updating`); come back after `retryAfterMs` |
| `UNSUPPORTED_PROTOCOL` | No | Nimble Fox no longer speaks this SDK's protocol: update the SDK and publish again |
| `SCRIPT_ERROR` | No | A room script failed. Uploaded games have no room scripts |

```ts
import { mp, NimbleError } from "@nimblefox/sdk/multiplayer";

try {
  await mp.joinRoom(code);
} catch (error) {
  if (!(error instanceof NimbleError)) throw error;
  if (error.code === "ROOM_NOT_FOUND") showMenu("No room has that code.");
  else if (error.retryable) setTimeout(retry, error.retryAfterMs ?? 1000);
  else showMenu(error.message);
}
```

## Leaderboards: LeaderboardError

`leaderboards.submit` and `leaderboards.get` reject with a `LeaderboardError` that has `code`, `retryable` and,
when given, `retryAfterMs`. An argument that can't be right (a bad board ID, score, scope or count) rejects with a
`TypeError` instead, before anything is sent.

| Code | Retryable | Meaning |
| --- | --- | --- |
| `UNAVAILABLE` | No | No page frames the game, so there are no boards here. Play on without them |
| `NO_ANSWER` | Yes | Nothing answered within 5 s |
| `BAD_REQUEST` | No | The page refused the call, such as a board `nimblefox.json` doesn't declare or a score outside its bounds |
| `TOO_LARGE` | No | `meta` is over 1,024 bytes as JSON |
| `RATE_LIMITED` | Yes | More than one score per board every 10 s; wait `retryAfterMs` |
| `NETWORK` | Yes | The connection failed |
| `TIMEOUT` | Yes | The service didn't answer in time |
| `SERVER_ERROR` | Yes | Something failed on Nimble Fox's side |

The page may answer other codes; those are not retryable.

## Players, data and achievements: NimblePlayerError

`player`, `data` and `achievements` calls reject with a `NimblePlayerError` that has `code`, `retryable` and
`message`, plus extra fields for some codes.

| Code | Retryable | Meaning |
| --- | --- | --- |
| `UNAVAILABLE` | Yes | On a Nimble Fox game page, no answer came within 15 s |
| `CONFLICT` | No | `data.set` with `ifRevision`, and the value changed meanwhile. The error has the current `value` and `revision` |
| `UNKNOWN_ACHIEVEMENT` | No | The version's `nimblefox.json` doesn't declare that achievement |
| `TOO_LARGE` | No | A value is over 16 KiB, or the player's data over its total |
| `LIMIT_RATE` | Yes | Too many reads or writes; the error has `retryAfter` |
| `NEEDS_GESTURE` | No | `player.signIn()` wasn't called from a tap or key press, or is resting after the player closed it |
| `BUSY` | No | The sign-in is already open |
| `AUTH_CHANGED` | No | The player signed in or out before a held write was sent; it wasn't kept |
| `NOT_SERVED` | No | (In `onRefused` only.) Player services were switched off; set the value again to keep it in memory |

Outside a page that serves player services, calls don't reject: they run in memory and answer with `local: true`.

## Saves: nf:save

`saves.save()` never throws: problems show in `saves.status` (`blocked`) and `saves.code`. `saves.load()` rejects
only with `LOAD_FAILED`. The `nf:save:error` message carries the same codes.

| Code | Retryable | Meaning |
| --- | --- | --- |
| `LOAD_FAILED` | Yes | The save couldn't be read. Show a retry; never start over |
| `LEASE` | No | The game's lease on the save ended, as after the player's Clear progress. Stop writing |
| `CONFLICT` | No | Another tab or device saved meanwhile |
| `STALE_SEQUENCE` | No | A write's `seq` isn't above the last one |
| `TOO_LARGE` | No | The save is over 512 KiB as JSON |
| `BAD_JSON` | No | The value can't be saved as JSON, or the stored save isn't valid JSON |
| `RATE_LIMITED` | Yes | Too many requests; try again after `retryAfterMs` |
| `STORAGE_UNAVAILABLE`, `LOCAL_QUOTA` | Yes | The device couldn't store the write this time. The SDK sends it again |
| `AUTH_CHANGED` | No | The player signed in or out; load again in a fresh page |
| `UNSUPPORTED_PROTOCOL` | No | The page doesn't speak this save protocol |

After `LEASE`, `CONFLICT`, `AUTH_CHANGED` or `UNSUPPORTED_PROTOCOL`, the `saves` module stops writing: the page
restarts the game so it loads the save again.

## In-game purchases

Store calls reject with an `Error` whose `code` is one of these. None is worth an automatic retry.

| Code | Meaning |
| --- | --- |
| `unavailable` | The store isn't set up here; every call is refused |
| `bad_request` | The call can't be right |
| `busy` | Another purchase is still open |
| `unknown_product` | The store doesn't sell that key now |
| `already_owned` | The player already owns that kept item |
| `not_found` | The order or item wasn't found |
| `failed` | Anything else |

## Command line

`npx nimblefox` prints each problem with its code, cause and fix; `--json` puts them in `error.code`. Its own exit
codes are 2 for a usage error (`USAGE`), 3 for a sign-in problem, 4 when a check fails (as `test` and invalid
manifests do), 5 for a limit, 6 for a server error, 7 for a network error, and 130 when interrupted.
Run `npx nimblefox <command> --help` for each command's flags.
