# Saves

Nimble Fox keeps one save per player for each game: on the player's device, and in their Nimble Fox account when
they are signed in. A guest's save stays on their device. The player sees under the game where their progress is
kept, and can clear it there.

Your game uses the save in one of three ways:

- [`saves` from the SDK](#the-saves-module): load once, save whenever something changes. Best for new games.
- [`localStorage`](#localstorage): many games need no change at all.
- [The `nf:save` messages](#the-nfsave-messages): for engines that can't use the SDK, or full control.

Unity WebGL builds keep their [PlayerPrefs](#unity-playerprefs).

## The saves module

```ts
import { saves } from "@nimblefox/sdk/player";

type Progress = { level: number; coins: number };
const progress = (await saves.load<Progress>()) ?? { level: 1, coins: 0 }; // null the first time

// Whenever something changes:
saves.save(progress);
saves.save(progress, { progress: progress.level }); // optional: how far the player is, higher is further

saves.on("status", ({ status, code }) => showSaveIcon(status, code));
```

- `saves.load()` resolves the parsed save, or `null` when there is none yet. It rejects (with `code`
  `LOAD_FAILED`) only when the save can't be read. Then show a retry: never start over on top of progress you
  couldn't read.
- `saves.save(value, { progress? })` saves a JSON value of at most 512 KiB in the background, about once a second
  at most. It returns `true` when the save is queued and `false` when it is ignored. It never throws: problems show
  in `saves.status` and `saves.code`.
- Load before you save. A `save()` before `load()` has settled is ignored, so a save never replaces progress the game
  hasn't seen.
- The `progress` hint lets Nimble Fox keep the furthest save when a save from this browser and one from the
  player's account meet. Without hints, the later save wins.
- `saves.status` is `synced` (kept in the account), `local` (kept on this device), `waiting` (not sent yet) or
  `blocked` (see `saves.code`). `saves.on("status", listener)` returns a function that stops listening.
- `saves.local` is true when saves run in memory for this page only, because no Nimble Fox page answers.

Outside Nimble Fox (a plain local page, your own server) the module answers within 1.5 seconds and keeps the save in
memory, so your game works the same. On a Nimble Fox game page it never falls back to memory.

When your game loads a save before its first screen, add
`<meta name="nimble-loaded" content="manual">` to `index.html` and call `loaded()` once the save is loaded and the
screen shows ([the ready signal](hosting.md#the-ready-signal)).

## localStorage

The game's frame has no storage of its own, so Nimble Fox stands in for the browser's: `localStorage` and
`sessionStorage` work, with the usual `getItem`, `setItem`, `removeItem`, `clear`, `key` and `length`. IndexedDB
isn't available: `indexedDB.open` throws a `SecurityError`.

For a game published with `npx nimblefox deploy` whose pages or scripts name `localStorage`, Nimble Fox keeps
`localStorage` as the player's save:

- The game's scripts start once the page and its save have loaded, at most 2 seconds after the page starts, so the
  first line can read it. They run in the page's order, but after the page is parsed: `document.write` in them can't
  add to the page, so build it with DOM methods.
- A change is saved within half a second. When the player leaves, a change from its last half second can be lost, so
  save when the game's state changes, not only as the page closes.
- It holds up to 512 KiB as JSON. Past that, changes aren't saved for the rest of the visit, and the console says so
  once.
- The code must contain the word `localStorage` itself. Reaching it another way, as `window["local" + "Storage"]` or
  through an obfuscator, isn't seen, and `localStorage` then lasts only until the page closes.
- If the save can't be loaded, the game starts with an empty `localStorage` that lasts until the page closes, and
  the page says so under the game.

For other games, `localStorage` lasts only until the page closes. `sessionStorage` always lasts only until the page
closes. A game that uses `saves` or the `nf:save` messages owns its save: its `localStorage` then stays in memory.

`npx nimblefox test` reloads a game whose code names `localStorage` once after it has saved, and fails with
`SAVE_NOT_KEPT` if a key it saved is gone.

## The nf:save messages

With these messages your game decides when to save, and learns when the save is kept. The `saves` module speaks
them for you.

Each message goes to the page with `parent.postMessage(message, "*")`. Each answer comes back as a `message` event
whose `source` is `parent`. Every message carries `protocol: 1`, a `session` your game picks once per page, and a
new `requestId` for each request. Both are 8 to 64 letters, digits or hyphens. Each answer repeats them.

| The game sends | The page answers |
| --- | --- |
| `nf:save:load` | `nf:save:data`, with `data` (a JSON string, or `null` when there is no save yet), its `schemaVersion`, a `lease`, `scope` (`local` or `cloud`) and `maxBytes` |
| `nf:save:write`, with `lease`, `seq`, `schemaVersion` and `data` | `nf:save:ack`, with the `seq` it kept |
| `nf:save:flush`, with `lease`, and optionally `seq`, `schemaVersion` and `data` | `nf:save:ack`, once everything is kept on the device |

- `data` is JSON text, at most 512 KiB (524,288 bytes) in UTF-8.
- `seq` is a whole number above 0 that goes up with each write. `schemaVersion` is a whole number above 0 that you
  choose for your own format.
- Load once before you write, and start the game with the data you got. A load that fails is never an empty save:
  wait, or ask again.
- A refusal is `nf:save:error`, with a `code` and `retryable`. The codes are in
  [Errors](errors.md#saves-nfsave).
- The page may also send `nf:save:status`, which says where the save is.

```ts
const session = "game-" + crypto.randomUUID();
const waiting = new Map<string, (answer: any) => void>();
addEventListener("message", ({ source, data: answer }) => {
  if (source === parent && answer?.session === session) waiting.get(answer.requestId)?.(answer);
});
const ask = (message: object) =>
  new Promise<any>((resolve) => {
    const requestId = crypto.randomUUID();
    waiting.set(requestId, resolve);
    parent.postMessage({ ...message, protocol: 1, session, requestId }, "*");
  });

const { type, data, lease, code } = await ask({ type: "nf:save:load" });
if (type === "nf:save:data") {
  const save = data === null ? { visits: 0 } : JSON.parse(data);
  save.visits += 1;
  parent.postMessage({ type: "nimble-loaded" }, "*");
  const kept = await ask({ type: "nf:save:write", lease, seq: 1, schemaVersion: 1, data: JSON.stringify(save) });
  console.log(kept.type === "nf:save:ack" ? "Saved" : "Not saved: " + kept.code);
} else {
  showError("Couldn't load the save: " + code);
}
```

This page also has `<meta name="nimble-loaded" content="manual">`, because it sends the ready signal itself once the
save is loaded.

## Unity PlayerPrefs

A Unity WebGL build's `PlayerPrefs` last between visits for a player signed in to Nimble Fox, up to 1 MB, once the
game calls `PlayerPrefs.Save()`. For anyone else they last only while the game is open. A `.jslib`'s own
`localStorage` doesn't last.

## Testing

`npx nimblefox dev` and `npx nimblefox test` answer the `nf:save` messages in memory and keep `localStorage` the
same way, so your game behaves there as it does on Nimble Fox.
