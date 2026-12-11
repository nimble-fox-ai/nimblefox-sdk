# Godot

The Nimble Fox addon brings the whole SDK to Godot 4.4+ web exports: multiplayer rooms, in-game purchases,
leaderboards, saves, the player, per-game data, achievements and the ready signal. It carries the
[JavaScript SDK](../packages/js/README.md) and calls it through `JavaScriptBridge`, so a Godot game gets exactly
what an HTML5 game gets, and every guide in these docs applies: the addon only changes how you call it.

It is GDScript only. Godot 4 can't export C# projects to the web.

Use Godot 4.4 or newer. A Godot 4.3 web export doesn't start on Nimble Fox: it reads `navigator.serviceWorker`, which
the game page's sandbox refuses.

## Install

1. Copy [`packages/godot/addons/nimblefox`](../packages/godot/addons/nimblefox) into your project as
   `addons/nimblefox`.
2. In **Project → Project Settings → Plugins**, enable **Nimble Fox**. That adds the `NimbleFox` autoload.
3. In **Project → Export**, add a **Web** preset with **Thread Support** off. Nimble Fox's page doesn't allow the
   `SharedArrayBuffer` a threaded export needs.

The [Godot quickstart](../examples/godot-quickstart) is a complete project.

## Calls

Every call is awaited and returns a `NimbleFoxResult`: `ok` with its `value`, or `code` and `message`.

```gdscript
var r := await NimbleFox.submit_score("best", 4200)
if r.ok:
    print("rank ", r.value.rank)
elif r.retryable:
    print("try again in ", r.retry_after_ms, " ms")
else:
    print("no board here: ", r.code)
```

Values are what the JavaScript SDK returns, as Godot values: objects are `Dictionary`, arrays are `Array`, numbers
are `float`, and bytes are `PackedByteArray`.

Run in the editor or as a desktop build, every call answers `UNAVAILABLE`. On a web page that isn't Nimble Fox's,
calls answer as the JavaScript SDK does there: boards are `UNAVAILABLE`, saves run in memory. Either way the game
keeps playing.

| Call | Does |
| --- | --- |
| `NimbleFox.loaded()` | Tells the page the first screen can be played. Call it once the title screen shows |
| `player_get()`, `player_sign_in()` | Who is playing: `{id, name, guest, canSignIn}`; Nimble Fox's sign-in for a guest |
| `saves_load()`, `saves_save(value, progress)` | The game's save, any JSON value up to 512 KiB ([Saves](saves.md)) |
| `submit_score(board, score, meta)`, `get_board(board, scope, count)` | [Leaderboards](leaderboards.md) |
| `unlock(id)` | An achievement ([Players and achievements](players-and-achievements.md)) |
| `mp_init()`, `create_room(mode)`, `join_room(code)`, `quick_play(mode)` | [Multiplayer](multiplayer.md): the room is a `NimbleFoxHandle` |
| `store_products()`, `store_buy(id)`, `store_confirm(order)` | [In-game purchases](store.md) |

Anything else in the JavaScript SDK is reached with `call_sdk(part, method, args)`, where `part` is `mp`, `room`,
`net`, `social`, `player`, `saves`, `data`, `achievements`, `leaderboards` or `store`:

```gdscript
var write := await NimbleFox.call_sdk("data", "set", ["deck", [1, 2, 3]])
var rooms := await NimbleFox.call_sdk("mp", "listRooms", [{"mode": "duel"}])
var status := await NimbleFox.call_sdk("saves", "status")   # a field reads its value
```

## Rooms and events

A room is a `NimbleFoxHandle`. Call its methods with `request`, read its fields with `prop`, and hear its events
with `listen`. Events and their arguments are the [multiplayer guide's](multiplayer.md).

```gdscript
var joined := await NimbleFox.quick_play("duel")
if not joined.ok:
    return
var room: NimbleFoxHandle = joined.value
room.listen("ready", func(info): print("in room ", info.code))
room.listen("event", func(e): print(e.from, " sent ", e.type, " ", e.data))
room.listen("closed", func(reason): print("closed: ", reason))
await room.request("send", ["move", {"x": 3, "y": 1}])
var me := await room.prop("me")
```

Events that have a method of their own are listened to by its name:

```gdscript
NimbleFox.listen("store", "onPurchase", func(purchase):
    give(purchase.product)
    NimbleFox.store_confirm(purchase.order))
```

`listen` returns an id for `NimbleFox.unlisten(id)`. Call `room.release()` once the game no longer needs a room.

A method that takes a function as an argument can't be called from Godot: the bridge carries JSON only.

## Saves

Godot's `user://` folder lives in the browser's IndexedDB, which the sandbox around a game on Nimble Fox refuses, so
files written there are lost when the page closes. Keep the game's progress in one JSON value with
`NimbleFox.saves_load()` and `saves_save()` instead: Nimble Fox keeps it on the player's account for a member, and on
the device for a guest. `ConfigFile` and `FileAccess` still work within one visit.

## Publishing

Put `nimblefox.json` (and `multiplayer.json` for rooms) in the export folder beside `index.html`, then:

```sh
cd build
npx nimblefox dev      # play it locally inside a stand-in for Nimble Fox's player
npx nimblefox deploy   # upload, release and print the play link
```

A Godot export uploads as it is: `.pck` and `.wasm` are allowed, up to 100 MiB per file
([hosting rules](hosting.md)). Godot's own PWA service worker doesn't run on Nimble Fox: leave
**Progressive Web App** off.

## How it works

The addon's `sdk_source.gd` is the JavaScript SDK's `nimblefox.global.js`, base64-encoded so exports need no extra
files. On start, `nimblefox.gd` evaluates it in the page, which makes `NimbleFoxSDK` and `NimbleFoxBridge`, and
attaches one callback. Each call is a JSON request to the bridge, and each answer and event a JSON message back
([`src/bridge.ts`](../packages/js/src/bridge.ts)). The page protocols have one implementation for every engine.
