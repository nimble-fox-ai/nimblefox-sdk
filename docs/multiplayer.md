# Multiplayer

Nimble Fox runs real-time rooms for your game. You write no server code: the page around your game relays messages
between the players' pages, and your game talks to its room through the SDK. This page covers SDK 2.0 for HTML5
games. The C# API is the same, name for name ([C#](csharp.md), [Unity](unity.md)).

Multiplayer is available for HTML5 games. Uploaded Unity WebGL builds can't play online yet.

## Contents

- [The two objects](#the-two-objects)
- [multiplayer.json](#multiplayerjson)
- [Start: who is playing](#start-who-is-playing)
- [Quick play](#quick-play)
- [Invites and private rooms](#invites-and-private-rooms)
- [Open lobbies](#open-lobbies)
- [Matches](#matches)
- [The host and seats](#the-host-and-seats)
- [Players and presence](#players-and-presence)
- [Shared state and messages](#shared-state-and-messages)
- [Choosing an architecture](#choosing-an-architecture)
- [Turn-based games](#turn-based-games)
- [Smooth movement](#smooth-movement)
- [Lockstep](#lockstep)
- [Persistent servers](#persistent-servers)
- [Moderation](#moderation)
- [Switching rooms and modes](#switching-rooms-and-modes)
- [Errors and limits](#errors-and-limits)
- [Testing](#testing)

## The two objects

```ts
import { mp, room } from "@nimblefox/sdk/multiplayer";
```

- `mp`: who is playing, and making, finding and joining rooms. Every `mp` call except `mp.loaded()` returns a
  Promise.
- `room`: the room this player is in. A game is in one room at a time.

The page around your game draws nothing for multiplayer: no lobby, no room code, no Start button, no Match over
screen. Your game draws all of them. The page holds the player's session and the room's connection; your game never
opens a socket.

The game runs in a sandboxed frame where forms don't submit. Use click and Enter handlers, not a `<form>`.

Without a bundler, import from the one-file build (`./nimblefox.js`) or from `./nimble-multiplayer.js`, which holds
only the multiplayer part. Both are in the package's `dist/` folder.

## multiplayer.json

A build that plays online has a `multiplayer.json` next to its `index.html`. It names the SDK version and the
game's modes:

```json
{
  "format": 1,
  "sdk": "2.0.0",
  "architecture": "sync",
  "solo": "solo",
  "modes": [
    { "id": "arena", "architecture": "sync", "minPlayers": 2, "maxPlayers": 4, "label": "Arena", "start": "auto", "lobby": "open" }
  ]
}
```

| Key | Rule |
| --- | --- |
| `format` | `1`. |
| `sdk` | The SDK version the game uses, such as `"2.0.0"`. |
| `architecture` | `sync`, `turns-live` or `lockstep` ([choosing](#choosing-an-architecture)). |
| `solo` | How the game plays without a room: `solo`, `bots` or `practice`. |
| `modes` | At least one mode. All modes together use at most two architectures. |
| `modes[].id` | Unique. 1 to 64 letters, digits, `_`, `:` or `-`. `mp.quickPlay` and `mp.createRoom` name it. |
| `modes[].architecture` | `sync`, `turns-live` or `lockstep`. |
| `modes[].minPlayers`, `maxPlayers` | Whole numbers, 1 ≤ `minPlayers` ≤ `maxPlayers`. |
| `modes[].start` | `host` (the default: the host's `room.start()` starts each match) or `auto` (a match starts once `minPlayers` are in). |
| `modes[].lobby` | `"open"` lists the mode's public rooms for `mp.listRooms`. Leave it out otherwise. |
| `modes[].label` | Optional. At most 24 characters, for your game to show. |
| `quickPhrases` | Optional. At most 20 phrases of at most 40 characters, which players send from the page's chat. |
| `servers` | Optional. [Persistent servers](#persistent-servers). |

An uploaded game can't use these: other architectures (they need server code), `"transport": "direct"` (rooms go
through the page), `ranked` or `validator` on a mode, `quickPlay` on a mode (quick play needs no flag, only the
call), and a `social` block (leaderboards go in [`nimblefox.json`](leaderboards.md)). A `multiplayer.json` that breaks a
rule fails the upload with `MANIFEST_INVALID`, naming the first field that broke a rule and, where it takes one of a
few values, the values it accepts.

Publishing a version with a valid `multiplayer.json` turns online play on for the game. The game's owner can turn
it off and on again with `npx nimblefox multiplayer off` and `on` ([Publishing](publishing.md)).

## Start: who is playing

```ts
const session = await mp.init(); // answers within 3 s
if (!session.available) playAlone(session.reason); // every other call would reject with MULTIPLAYER_OFF
```

`mp.init()` resolves an `MpSession`:

- `available`: whether online play works here. When it is false, `reason` says why: `off` (online play is off for
  this game or player), `timeout` (no answer within 3 s; `mp.on("available", (session) => …)` may still come),
  `unsupported-host` (not inside a page that hosts games, as on a plain local web server), `service-down` or
  `not-online-version`. Keep the game playable alone.
- `player`: `{id, name, guest, signedIn, isOwner}`. `id` is this player's ID in the game's rooms (a "pid").
- `launch`: what the page was opened for, or `null`. `{room, invitedBy?}` from an invite link, `{server}` from a
  server's link, `{resume: {room}}` or `{resume: {server}}` after the game reloaded while seated. The seat is held
  for 10 seconds: join it again with `mp.joinRoom` or `mp.joinServer`, and the others see no one leave.
- `host`: `{kind, origin}`, `kind` being `site`, `custom-domain` or `embed`.
- `capabilities`: `mp-rooms` always; `mp-lobbies` where `mp.listRooms`, `room.setMeta` and `room.setAccess` work;
  `mp-servers` where servers do. Hide what isn't listed.
- `modes`: the modes from `multiplayer.json`. `sdk`: the SDK's version.

`mp.init()` also sends the [ready signal](hosting.md#the-ready-signal) when it settles. If your first screen shows
sooner, call `mp.loaded()` then. Never post `nimble-loaded` by hand as well: each one counts as a play.

`mp.on("player", (player) => …)` fires when the player signs in or out or switches account. A seat keeps its old ID
until it ends. Every `on` returns a function that unsubscribes, as `mp.off(name, cb)` and `room.off(name, cb)` do.

## Quick play

Quick play seats the player in an open public room of the mode, the fullest with a free seat first, or opens a new
public room when none has one. It never seats anyone in a private room. `where` keeps only rooms whose `meta` has
those values, and becomes a new room's `meta`.

Register your handlers before the call: `ready` follows its answer.

```ts
room.on("ready", () => console.log("hosting", room.isHost));
room.on("match", (m) => {
  if (m.phase === "started") room.send("hello", { name: room.me?.name });
});
room.on("event", ({ type, from, data }) => console.log(type, "from", from, data));

const seat = await mp.quickPlay({ mode: "arena", where: { map: "desert" } });
console.log("seated in", seat.mode, seat.access); // "arena", "public"
```

`mp.quickPlay`, `mp.createRoom` and `mp.joinRoom` resolve an `MpRoom`: `{roomId, code, mode, access, maxPlayers,
isHost, inviteUrl}`. Its `isHost` is true only from `createRoom`. After quick play or a join, the room picks its
host as the player arrives, so read `room.isHost` and `room.players` once `ready` has fired.

## Invites and private rooms

`mp.createRoom({mode, access?, meta?})` makes a room and seats this player as its host. The room is private unless
`access` is `"public"`: only its code and invite link reach it, and quick play never fills it. That is how you make
an invite-only game. The room always has the mode's `maxPlayers` seats.

```ts
const session = await mp.init();
const invited = session.launch?.room;
if (invited) await mp.joinRoom(invited).catch(() => showMenu()); // opened from a friend's invite link

// …or from your game's "Play with a friend" button:
await mp.createRoom({ mode: "duel" });
showCode(room.code); // another device types it into mp.joinRoom(code)

copyButton.onclick = async () => {
  const { copied, url } = await room.copyInvite(); // call it from a click
  if (!copied) showLink(url);
};
shareButton.onclick = () => room.shareInvite({ text: "Play with me!" }); // the device's share sheet, where there is one
```

- `mp.joinRoom(code)` joins by a code, in either case. A code of no room rejects with `ROOM_NOT_FOUND`. A room that
  can't be joined (`ROOM_FULL`, `NOT_ALLOWED`, `RATE_LIMITED`) rejects, and a player already in a room stays there.
- `room.inviteUrl` is the invite link, which the page makes on its own address. It opens the game with
  `launch.room`. The browser's address bar is not the invite.
- `room.copyInvite()` resolves `{copied, url}`. `room.shareInvite({text?})` resolves `{shared}`.
- Joining another room leaves this one: `room.on("closed")` fires with `"switched"`, then `ready` for the new room.
  Joining the room you are already in keeps you there.
- The host's `room.setAccess("private")` takes a room off the lists and out of quick play (its code and link still
  work). `room.setAccess("public")` lists it.

## Open lobbies

A mode with `"lobby": "open"` lists its public rooms that are waiting for their match. Your game draws the list and
polls it every few seconds while it shows (at most 30 lists a minute).

```ts
const open = await mp.listRooms({ mode: "arena", where: { map: "forest" } });
if (open.length === 0) {
  await mp.createRoom({ mode: "arena", access: "public", meta: { map: "forest" } });
} else {
  const { code, players, maxPlayers, meta, phase, full } = open[0];
  console.log("found", meta.map, `${players}/${maxPlayers}`, phase, full);
  await mp.joinRoom(code);
}
```

- `mp.listRooms({mode?, where?, limit?})` resolves `RoomSummary[]`: `{code, mode, players, maxPlayers, meta, region,
  phase, full, start}`. Rooms with a free seat come first, then the fullest, then the oldest.
- `meta`: at most 8 keys (`[a-z][a-zA-Z0-9_]{0,23}`), each a string of up to 64 characters, a finite number or a
  boolean, 1 KiB in all. A refused value rejects with `BAD_META` and names `error.field`.
- The host's `room.setMeta(meta)` replaces the room's meta, at most once a second. Anyone else's rejects with
  `HOST_ONLY`.
- A player hosts one open public room per game. A second one closes the first if it is empty, else rejects with
  `NOT_ALLOWED` (`error.reason` is `one-open-room`). A public room that stays empty for a minute closes.

## Matches

A room's match goes through four phases: `waiting`, `countdown` (3 s), `started` and `over`. A room's first `ready`
is its waiting room. Your game hears the last two phases as `room.on("match", ({phase}) => …)`: play starts on
`"started"` and ends on `"over"`. The mode's `start` says what ends the waiting:

- `"host"` (the default): the host's `room.start()` starts the countdown. It needs `minPlayers` players; below that
  the call rejects with `NOT_ALLOWED`. Ready is advisory, for your game to show.
- `"auto"`: the room counts down by itself once `minPlayers` players are in, and `room.start()` rejects with
  `NOT_ALLOWED`.

A countdown that drops below `minPlayers` (a player left) goes back to waiting. Quick play rooms follow the mode's
`start` too: with `"host"`, the host must call `room.start()` however many players quick play seats.

```ts
let round = 0;
room.on("ready", () => room.setReady(true));
room.on("readiness", ({ allReady }) => {
  if (room.isHost && allReady && room.players.length === 2 && round === 0) room.start();
});
room.on("match", async (m) => {
  if (m.phase === "started") {
    round += 1;
    if (room.isHost) room.endMatch({ winner: room.me!.id, scores: { [room.me!.id]: round } });
  } else {
    const [top] = m.standings ?? [];
    showMatchOver(top?.pid === room.me?.id ? "You won" : "You lost");
    if (room.isHost && round === 1) await room.playAgain();
  }
});
```

- `room.setReady(ready)` sets this player's Ready. Every game hears `room.on("readiness", ({pid, ready, allReady}) => …)`.
- `room.start()`: the host starts the match. Anyone else's rejects with `HOST_ONLY`.
- `room.endMatch({winner?, scores?})`: the host's game ends the match with its result: a winner's pid and scores by
  pid (finite numbers). Only the host's call counts; others are ignored with a console warning. A call before the
  match has started posts nothing and warns once. The room ranks the winner first, then by score, highest first;
  equal places share a rank. `room.endMatch()` ends it with no result.
- `room.on("match", ({phase, standings}) => …)`: `"started"` for each match, and `"over"` with `standings`
  `[{pid, rank, score?}]`. Each phase comes once; a reconnect doesn't repeat it.
- `room.playAgain()`: after Match over, the host starts the next match in the same room. Don't call it in an
  `"auto"` mode: the room waits again and starts the next match by itself, and `playAgain` rejects with
  `NOT_ALLOWED`.
- When a player leaves mid-match, the match goes on. Your game decides what happens, for example by ending it with
  the remaining player as `winner`.

## The host and seats

The player who made the room, or the first one in a room that quick play or a link opened, hosts it, in seat 0. The
next players take seats 1, 2 and so on, in the order they came. The host's game runs what only one page should:
`room.start()`, `room.endMatch`, `room.playAgain`, `room.setMeta`, `room.setTimer` and kicks.

- When the host leaves, one of the remaining players hosts at once: every game gets `room.on("host", (player) => …)`,
  and `room.isHost` is true on that player's page only.
- Seats are kept, never renumbered. A newcomer takes the lowest free seat, so after the host of seat 0 has left, the
  next player in takes seat 0 without hosting. Read `room.isHost`, or each player's `isHost` and `seat`; never
  assume the host is in seat 0.
- Keep what the host decides in shared keys ([below](#shared-state-and-messages)), so a new host can carry on.

```ts
room.on("host", (player) => showHostControls(player.isMe));
const hostSeat = room.players.find((p) => p.isHost)?.seat;
```

## Players and presence

- `room.players`: the players in seat order, each `{id, name, color, seat, isHost, isMe, isSpectator, guest,
  status}`. `color` is 0 to 11. `status` is always `"here"`: the SDK reports no away or reconnecting players.
- `room.me` is this player, `room.isHost` whether it hosts, `room.code` the room's code, and `room.info` the `ready`
  event's info: `{roomId, modeId, region, rejoined, server?, mineVersion?}`.
- `room.on("join", (player) => …)` and `room.on("leave", (player, reason) => …)`. `room.on("update", (player) => …)`
  when a player's name or colour changes.
- `room.on("connection", (state) => …)`: `connecting`, `connected`, `reconnecting`, `resumed` or `lost`. The page
  reconnects by itself.
- `room.on("paused", (paused) => …)`: this player's tab was hidden or shown. `room.on("spectators", (count) => …)`.
- `room.leave()` gives up the seat. `room.on("closed", (reason) => …)` fires with `"left"`, and the game goes on in
  the same page. Other reasons are `switched`, `kicked`, `room-closed` and, on a server, `updated`. Show your menu.
- `room.on("chat", ({from, kind, id, text}) => …)` brings the room chat that players send from the page around the
  game.
- `mp.count()` and `room.emote()` exist in the API but aren't served yet: `mp.count` rejects with `UNSUPPORTED`, and
  emotes are dropped.

## Shared state and messages

```ts
room.send("move", { x, y }); // to the others; or { to: "all" }, "host", or "player" with { playerId }
room.on("event", ({ type, from, data }) => apply(from, type, data));

room.setMine({ x, y }); // this player's own keys, merged into what it set before; sent at most every 50 ms
room.on("state", (player) => draw(player.id, room.getState(player.id)));

room.setShared("scores", next); // a shared key, host-only unless { hostOnly: false }
room.on("shared", (key) => draw(room.getShared(key), room.getRevision(key)));
const applied = await room.setSharedIf("turn", nextTurn, room.getRevision("turn")); // compare-and-set

room.setTimer("round", 60); // the host's: the room raises room.on("timer", (name) => …) after 60 s
```

- `room.send(type, data, opts?)` raises `event` in the other players' games. With `{ to: "all" }` it raises it in
  this player's game too, at once. It returns `{ok: true}` or `{ok: false, code}`, where `code` is `TOO_LARGE` (over
  16 KiB), `RATE_LIMITED` (over 60 messages a second), `NOT_IN_ROOM`, `BAD_REQUEST` or `NETWORK`. It never throws.
- `room.setMine(patch)` merges the patch's keys into this player's state, which the others see. A key left out keeps
  its value; set it to `null` to clear it. Each player's state holds 1 KiB; a patch past that is refused with
  `TOO_LARGE` as a `room.on("error")`.
- `room.setShared(key, value, {hostOnly?})`: `hostOnly` is true unless given, so the host's write without
  `{hostOnly: false}` closes an open key to others again. A non-host's write to a host-only key is refused with
  `HOST_ONLY`.
- `room.getShared(key)` is the value the room confirmed: a write shows only once the room sends it back. When the
  host writes one key twice quickly, build the second value from its own last write, not from `getShared`.
- `room.setSharedIf(key, value, rev)` resolves whether the room applied it, which it does only when the key is still
  at revision `rev`.

## Choosing an architecture

| Architecture | Fits | How state flows |
| --- | --- | --- |
| `sync` | Most games: action, co-op, party games, anything where each player owns their own state | Each player shares its state with `setMine`; the host decides the rest in shared keys |
| `turns-live` | Turn by turn with everyone present: board, card and puzzle games | The host's game decides each turn and writes it to shared keys |
| `lockstep` | Deterministic simulations: fighting games, RTS | Every page runs the same simulation on everyone's inputs |

All three are relay rooms: the page passes messages between players' games, and no code of yours runs on a server.
The host's game is the authority, so these rooms suit friendly and co-op play. They aren't cheat-proof.

## Turn-based games

In a `turns-live` mode, keep the game's state in shared keys and let the host's game decide. Players send their
moves to the host; the host checks each move against the rules and writes the new state.

```ts
type Board = { cells: (string | null)[]; turn: string; winner: string | null };

// A player's move goes to the host only.
function play(cell: number) {
  room.send("move", { cell }, { to: "host" });
}

// The host's game is the referee.
room.on("event", ({ type, from, data }) => {
  if (!room.isHost || type !== "move") return;
  const board = room.getShared("board") as Board;
  const { cell } = data as { cell: number };
  if (board.winner || board.turn !== from || board.cells[cell] !== null) return; // not their turn, or taken
  const cells = board.cells.slice();
  cells[cell] = from;
  const next = room.players.find((p) => p.id !== from)?.id ?? from;
  room.setShared("board", { cells, turn: next, winner: winnerOf(cells) });
});

room.on("shared", (key) => {
  if (key === "board") drawBoard(room.getShared("board") as Board);
});

room.on("match", ({ phase }) => {
  if (phase === "started" && room.isHost) {
    room.setShared("board", { cells: Array(9).fill(null), turn: room.players[0].id, winner: null });
  }
});
```

Because the state lives in shared keys, a new host picks up where the old one left off. If the host plays too, its
own moves can go through the same path with `{ to: "all" }`, or the host can apply them directly. End the match with
`room.endMatch({ winner })` when the host's rules say it is over. The
[turn-based cards example](../examples/turn-based-cards) is a complete game built this way.

## Smooth movement

Other players' states arrive every 50 ms or so. Draw them a little in the past and blend between samples. These
helpers are plain classes: they work anywhere, offline included.

```ts
import { Interpolator, NetPredictor, createMovementModel } from "@nimblefox/sdk/multiplayer";

const smooth = new Interpolator({ extrapolateMs: 100 });
smooth.push(1000, { x: 0, y: 0 });
smooth.push(1100, { x: 10, y: 4 });
smooth.sample(1050); // { x: 5, y: 2, z: 0 }

const walk = createMovementModel("TopDown2D", { maxSpeed: 5, accel: 1000, decel: 1000 });
const me = new NetPredictor(walk, { x: 0, y: 0, vx: 0, vy: 0 }, (s: any) => ({ x: s.x, y: s.y, z: 0 }));
const seq = me.predict({ moveX: 1, moveY: 0 }, 0.1);
me.reconcile({ x: 0.5, y: 0, vx: 5, vy: 0 }, seq);
```

- `Interpolator`: `push(serverTimeMs, {x, y, z?})` adds samples, and `sample(renderTimeMs)` gives the position
  between them, extrapolated up to `extrapolateMs`, snapping past `teleportDistance`. Draw others at
  `time.renderTime`, the room's clock minus `interpolationDelay`, which `time` keeps from the room's pings
  (`time.serverNow()`, `time.rtt`).
- `NetPredictor`: client-side prediction for this player. `predict(input, dt)` steps the model and returns the
  input's seq; `reconcile(serverState, ackSeq)` replays later inputs on the confirmed state. Draw
  `displayPosition`.
- `createMovementModel(name, params)` makes a model. `MOVEMENT_MODELS` lists them: `TopDown2D`, `Platformer2D`,
  `Walker3D` and `ArcadeCar`.

## Lockstep

In a `lockstep` mode each page runs the same deterministic simulation on everyone's inputs. A lockstep room starts
its match by itself once `minPlayers` are in.

```json
{ "format": 1, "sdk": "2.0.0", "architecture": "lockstep", "solo": "solo", "modes": [{ "id": "race", "architecture": "lockstep", "minPlayers": 2, "maxPlayers": 2, "label": "Race" }] }
```

```ts
import { mp, room, lockstep } from "@nimblefox/sdk/multiplayer";

// The world: each step adds every seat's input to a total. Only `step` changes it.
const world = { total: 0 };
const sim = {
  step(inputs: number[]) { for (const input of inputs) world.total += input; },
  save: () => new Uint8Array(Int32Array.of(world.total).buffer),
  load: (bytes: Uint8Array) => { world.total = new Int32Array(bytes.slice().buffer)[0]; },
  checksum: () => world.total >>> 0,
};
const STEP_MS = 1000 / 60;

room.on("match", (m) => {
  if (m.phase !== "started") return;
  const session = lockstep.start(sim, {
    encodeInput: (n: number) => Uint8Array.of(n),
    decodeInput: (bytes: Uint8Array) => bytes[0],
    defaultInput: 0,
  });
  session.on("desync", (frame: number) => console.warn("desync at", frame));
  let last = performance.now();
  let behind = 0;
  const frame = (now: number) => {
    behind = Math.min(behind + now - last, 250); // after a stall, catch up at most 15 steps
    last = now;
    while (behind >= STEP_MS) {
      session.setLocalInput(room.me!.seat + 1); // this step's input: the keys held now
      if (!session.tick()) break; // waiting for another seat's input: keep the time, try next frame
      behind -= STEP_MS;
    }
    requestAnimationFrame(frame); // draw(world) here
  };
  requestAnimationFrame(frame);
});

await mp.init();
await mp.quickPlay({ mode: "race" });
```

- On `match` `"started"`, `lockstep.start(sim, cfg)` wires a session to the room, with a seat for each player in
  `room.players`. `sim` has `step(inputsBySeat, frame)`, `save()`, `load(bytes)` and `checksum()`. `cfg` needs
  `encodeInput`, `decodeInput` and `defaultInput`; the rest comes from `LOCKSTEP_DEFAULTS` (rollback up to 8 frames,
  2 frames of input delay).
- The session keeps no time. Step it at a fixed rate, 60 steps a second, from a time accumulator. Each step, call
  `setLocalInput(input)`, then `tick()`. `tick()` returns true when it simulated a step, and false when it waits
  for another seat's input: keep the time and try again on the next animation frame. Never call `tick()` in a loop
  until it returns false.
- Skip sounds and effects while `session.isResimulating`. The session raises `desync` when checksums differ.
- Use `NFixed` (fixed point, 32.32) for arithmetic that must agree on every computer, as in
  `NFixed.mul(NFixed.fromRatio(3, 2), NFixed.ONE)`. Floating point may differ between browsers and devices.
- A lockstep room has no host: `room.isHost` is false on every page. `room.endMatch` only logs a warning there, so
  `match` `"over"` never comes, and `room.setTimer` and host-only `room.setShared` writes are refused with
  `HOST_ONLY`. The simulation decides when a match ends, the same on every page, and each page shows its own result.

## Persistent servers

A game may keep worlds that live on between sessions: servers listed in `multiplayer.json`, which anyone can list and
signed-in players join. The host's game runs the rules, which suits co-op and friendly worlds.

```json
{
  "format": 1,
  "sdk": "2.0.0",
  "architecture": "sync",
  "solo": "solo",
  "modes": [{ "id": "world", "architecture": "sync", "minPlayers": 1, "maxPlayers": 8, "label": "World" }],
  "servers": { "mode": "world", "stateVersion": 1, "list": [{ "id": "garden-1", "name": "Garden", "maxPlayers": 8 }], "sleepAfterMinutes": 10 }
}
```

```ts
room.on("migrate", ({ from, shared }) => {
  if (room.isHost) room.server?.keep({ ...shared, upgradedFrom: from }); // or room.server?.reset()
});
room.on("ready", () => {
  room.setMine({ seeds: 3 });
  if (room.isHost && !room.getShared("garden")) room.setShared("garden", { plants: 1 });
});

await mp.init();
const [server] = await mp.listServers();
await mp.joinServer(server.id);
```

- `servers` holds exactly `mode`, `stateVersion`, `list`, and optionally `sleepAfterMinutes` (default 10) and
  `drainMinutes` (default 30), both whole minutes from 1 to 1,440. `mode` names a `sync` mode, which always starts by
  itself. Raise `stateVersion`, a whole number, when the world's shape changes.
- `list` holds 1 to 16 servers, each with `id` (`a-z`, `0-9` and `-`, up to 32), `name` (up to 40 characters),
  `maxPlayers` (1 to 16) and an optional `region` (3 lowercase letters). Your plan limits how many servers a game
  may publish: 4 on the free plan and 16 on Pro.
- `mp.listServers()` resolves `ServerSummary[]`: `{id, name, players, maxPlayers, region, status, meta}`, `status`
  being `awake`, `asleep` or `updating`. `mp.joinServer(id)` needs a signed-in player (`SIGN_IN_REQUIRED`). It wakes
  an asleep server, rejects with `ROOM_FULL` for a full one and `ROOM_NOT_FOUND` for an ID `multiplayer.json`
  doesn't list. The SDK retries a waking server's `SERVER_ASLEEP_RETRY` once; an updating server rejects with it and
  `retryAfterMs`. The answer has `server` and no `code`; its `inviteUrl` opens the game with `launch.server`.
- The host is the player who has been on the server longest. Every shared key is the host's: another player's
  `setShared` rejects with `HOST_ONLY`. The shared world holds 30 KiB (a write past it is refused with
  `STATE_FULL`). Each player's `setMine` state (1 KiB) comes back to them when they return.
- The world is saved every 30 s when something changed (`room.on("saved", ({at}) => …)`), when the server sleeps
  (after `sleepAfterMinutes` empty) and when the service stops. The next join wakes it with its world.
- When you publish a new version, `room.on("updating", ({inMs}) => …)` fires. The server takes no new joins and
  closes the room with `"updated"` when the last player leaves or after `drainMinutes`. Only the published version
  plays on servers: a test build gets `VERSION_MISMATCH`.
- A server that wakes on another `stateVersion` opens empty and raises `migrate` `{from, to, shared, mine}` in its
  first host's game. Within 10 s, `room.server.keep(shared?)` keeps the world (changed as you like, within 30 KiB)
  or `room.server.reset()` starts afresh. No answer resets it. A player whose own saved state is older gets
  `info.mineVersion` `{from, to}` on `ready`.
- `room.server` is `{id, keep, reset}` on a server and `null` in any other room. Servers have no room `meta`. The
  room plays from the first join; `room.endMatch()` ends a round and the next starts at once.

## Moderation

- `room.kick(pid, {ban?, hours?})`: the host removes a player, who hears `closed` with `"kicked"` and may come back
  by code or link unless `{ban: "room"}`. On a server the game's owner and its moderators kick, not the host:
  `{ban: "server"}` or `{ban: "game"}`, for `hours` (1 to 8,760; without `hours` the ban never ends). At most 30
  kicks an hour per room.
- `room.report(pid, {reason})`, `reason` being one of `harassment`, `hateful`, `sexual`, `violent`, `cheating`,
  `inappropriate-name`, `underage`, `spam` or `other`. Reports carry no free text.
- `mp.block(pid)`: from then on, neither player sees rooms the other hosts in `mp.listRooms`, nor the other's room
  chat. It doesn't keep them apart: a code, quick play or a server can still seat them together. Players unblock
  from their profile; `mp.unblock(pid)` rejects with `UNSUPPORTED`.
- `room.report` and `mp.block` need the player's confirmation, which the page asks for. They reject with
  `NOT_IN_ROOM` when that player isn't in this player's room, `NOT_ALLOWED` with `reason` `declined` when the
  player says no (or `unconfirmed` where the page can't ask), and `RATE_LIMITED` while another question is open.
- After an account switch while seated, kick, report, block and `joinServer` reject with `NOT_ALLOWED` (`reason`
  `identity-changed`) until the player leaves the room.

## Switching rooms and modes

A game moves its player to another room or mode in the same page, with no reload. `room.leave()` gives up the seat.
Once `room.on("closed", (reason) => …)` has fired with `"left"`, seat the player again with `mp.quickPlay`,
`mp.joinRoom` or `mp.createRoom`. Calling one of those while still seated leaves the old room for you: `closed`
fires with `"switched"`, then `ready` for the new room. Register your handlers once: they serve every room the
player is in.

```ts
room.on("closed", async (reason) => {
  if (reason === "left") await mp.quickPlay({ mode: "race" });
});
```

## Errors and limits

A refused call rejects with a `NimbleError`: `code`, `retryable`, `message`, and, where the answer says,
`retryAfterMs`, `reason`, `field` and `allowed`. Refusals inside the room come as `room.on("error", (error) => …)`.
Retry only a retryable code, after `retryAfterMs` when given.

```ts
import { mp, NimbleError } from "@nimblefox/sdk/multiplayer";

try {
  await mp.joinRoom(code);
} catch (error) {
  if (!(error instanceof NimbleError)) throw error;
  if (error.code === "ROOM_NOT_FOUND") showMenu("No room has that code.");
  else if (error.retryable) setTimeout(retry, error.retryAfterMs ?? 1000);
}
```

[Errors](errors.md#multiplayer-nimbleerror) lists every code.

`LIMITS` holds the numbers. The main ones:

| Limit | Value |
| --- | --- |
| A message (`room.send`) | 16 KiB (`LIMITS.maxMessageBytes`) |
| Messages | 60 a second (`LIMITS.maxMessagesPerSecond`) |
| A player's own state (`setMine`) | 1 KiB, sent at most every 50 ms |
| Players in a room | The mode's `maxPlayers` |
| A persistent server | 16 players, 30 KiB of shared state |
| Player colours | 12 (`LIMITS.paletteSize`) |
| An `mp` call | Times out after 30 s with `TIMEOUT` |

If Nimble Fox no longer speaks an old SDK's protocol, the SDK raises `UNSUPPORTED_PROTOCOL`. Update the SDK and
publish again. `PROTOCOL_VERSION` and `SUPPORTED_PROTOCOLS` say which protocol this SDK speaks.

## Testing

Run `npx nimblefox dev` and open its page in two browser tabs: each tab is a player in rooms on your computer (a
duplicated tab is the same player). Quick play seats any two tabs together; for a private room, open the invite
link it prints in the second tab. Any other local web server has no rooms, so there `mp.init()` answers
`available: false` and the game plays alone. Check that the game works both ways.

`npx nimblefox test` plays a game that has `multiplayer.json` with two copies of itself (`--players <n>` for
more), pressing its buttons as a person would. It fails if a player never joins the room, never sends its state, or
the room doesn't pass that state to the others within 2 seconds.

After you publish, open the play link in two separate browser sessions, such as a normal and a private window.
Each is its own player; windows of the same session are one player.

## Rarely needed

- `room.on("solo", ({mode, kind}) => …)` comes to games written for SDK 1.x. An SDK 2 game decides with
  `mp.init()` instead.
- `social` and `net` are for rooms with server code, which uploaded games don't have. Use `room`, and
  [`leaderboards`](leaderboards.md) for scores.
- `createNimble(options)` makes another SDK instance, as tests do. A game uses the exported `mp` and `room`.
- The wire helpers (`encodeFrame`, `decodeFrame`, `encodeBatch`, `parseSchema` and others) are for tools and tests.
