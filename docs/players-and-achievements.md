# Players and achievements

**Preview.** Player services are in preview and not yet on for every game on Nimble Fox. Where a page doesn't serve
them, on Nimble Fox or anywhere else, every call below falls back to a local stand-in (in memory), so your game works
everywhere and picks up real players once they're on.

An HTML5 game on its Nimble Fox page can ask who is playing, keep a little data for each player, and record their
achievements. Nimble Fox is the service: your game draws all of its own screens and never holds the player's token.

```ts
import { player, data, achievements, NimblePlayerError } from "@nimblefox/sdk/player";
```

Without a bundler, use `./nimblefox.js` or `./nimble-player.js`, which holds only this part (and [saves](saves.md)).

## Turn them on

Declare player services in `nimblefox.json`, next to `index.html` (or in the project folder when you use the CLI):

```json
{
  "player": true,
  "achievements": [
    { "id": "first-win", "title": "First win" },
    { "id": "collector", "title": "Collector", "description": "Find 50 gems.", "goal": 50 },
    { "id": "secret-room", "title": "Secret room", "hidden": true }
  ]
}
```

A version without `"player": true` gets none of this; `achievements` is read only beside it.

| Achievement key | Rule |
| --- | --- |
| `id` | 1 to 64 letters, digits, `_`, `:` or `-`. Unique. |
| `title` | 1 to 60 characters of plain text. |
| `description` | Optional. At most 160 characters of plain text. |
| `hidden` | Optional. `true` or `false` (default). |
| `goal` | Optional. A whole number from 1 to 1,000,000 (default 1). |

At most 100 achievements per version. A block that breaks a rule fails the upload, naming the field.

## Who is playing

```ts
const me = await player.get(); // {id, name, guest, canSignIn}
```

- `id` is this player's ID in this game, the same one its leaderboards show, or `null` for a visitor who has no
  account yet.
- `name` is a generated name of two words. A game never gets the player's username.
- `guest` is true for a player without a member account.
- `local: true` marks the stand-in, `{id: "local-…", name: "Local Player", guest: true, canSignIn: false}`, which
  you get where no Nimble Fox page answers. Never keep anything keyed on a `local-` ID.

A game with leaderboards sees, in each board's answer, the name the board shows for this player. Show the board's
`me.name` beside its scores, so the player sees one name.

### Sign-in

```ts
signInButton.hidden = !me.canSignIn;
signInButton.addEventListener("click", async () => {
  try {
    const result = await player.signIn(); // the game restarts signed in, or { signedIn: false, reason }
    showMessage(result.reason === "cancelled" ? "Maybe later." : "Sign-in isn't available here.");
  } catch (error) {
    if (error instanceof NimblePlayerError) showMessage(error.message); // NEEDS_GESTURE, BUSY
  }
});
```

Call `player.signIn()` straight from the player's tap or key press, before any `await`, and only while `canSignIn`
is true. If the player signs in, the page restarts the game signed in, with its save kept, and the promise never
settles. Closing the sign-in resolves `{signedIn: false, reason: "cancelled"}`. Outside a frame it resolves
`{signedIn: false, reason: "unavailable"}`.

## Per-player data

```ts
const { revision } = await data.set("settings", { volume: 0.5 });
const settings = await data.get<{ volume: number }>("settings"); // the value, or null
const { values, revisions } = await data.all();
await data.set("coins", 10, { ifRevision: revisions["coins"] ?? null }); // only over that revision, else CONFLICT
```

Only the player reads their own data, through the game.

| Limit | Value |
| --- | --- |
| Keys | 1 to 64 of `a`–`z`, `0`–`9`, `_`, `.` and `-`, starting with a letter or digit; at most 64 a game |
| A value | 16 KiB as JSON |
| All of a player's values in a game | 128 KiB (32 KiB without an account) |
| Rate | 60 writes and 120 reads a minute per player and game |

- A write answers `{revision}`. Before a visitor's first tap or key press the page holds their writes and answers
  `{pending: true}`; reads return them, but they are lost if the page closes first. `{local: true}` means the write
  is kept for this page only.
- `data.onRefused(listener)` hears a held write that was refused later, as `{key, code, retryable: false, message}`.
  It returns a function that stops listening.

## Achievements

```ts
const { unlocked, new: justNow } = await achievements.unlock("first-win");
if (justNow) showToast("Achievement unlocked!");
await achievements.progress("collector", 12); // the highest value counts; it unlocks at its goal
const list = await achievements.list(); // [{id, title?, description?, hidden, goal, value, unlocked}]
```

- `unlock(id)` and `progress(id, value)` resolve `{value, unlocked, new}`. `new` is true only on the call that
  unlocked it.
- An ID the version doesn't declare is refused with `UNKNOWN_ACHIEVEMENT`.
- `hidden` is a display hint, not a secret: `list()` leaves out a hidden achievement's title and description until
  it is unlocked, but `nimblefox.json` is served with the game.
- Achievements carry no coins, XP or badges.
- `achievements.onRefused(listener)` hears a held write refused later, as `{id, code, retryable: false, message}`.

## Errors

A refusal rejects with a `NimblePlayerError` that has `code`, `retryable` and `message`. Ask again only when
`retryable` is true. On a Nimble Fox game page, a call that gets no answer within 15 seconds rejects with
`UNAVAILABLE` (retryable). See [Errors](errors.md#players-data-and-achievements-nimbleplayererror).

## Rules for games

- Never put the player's ID or name in a leaderboard score's `meta`.
- Never ask players for a password or any other credentials.
