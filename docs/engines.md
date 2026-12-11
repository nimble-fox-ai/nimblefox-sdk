# Any engine

A game made with any engine that exports to the web can use every part of the SDK: multiplayer, leaderboards,
saves, players and achievements, in-game purchases and the ready signal. Godot and Unity have packages of their own
([Godot](godot.md), [Unity](unity.md)). Every other engine uses the **engine bridge**: one script, and five functions
that take and give text.

This page is written so that a coding agent can add the SDK to a game in an engine it hasn't seen before.

| Engine | How it reaches the SDK |
| --- | --- |
| Plain JavaScript or TypeScript, Phaser, Three.js, PixiJS, Babylon.js, PlayCanvas, Excalibur, Kaboom, Cocos Creator | Directly: import `@nimblefox/sdk` or load a build file ([JavaScript engines](#javascript-engines)) |
| Construct 3, GDevelop | From a script in the project ([JavaScript engines](#javascript-engines)) |
| Godot 4.3+ | The [Godot addon](godot.md) |
| Unity 6 WebGL | The [Unity packages](unity.md) |
| C or C++ through Emscripten: raylib, SDL, SFML ports, custom engines | The bridge ([C and C++](#c-and-c-through-emscripten)) |
| Rust through wasm-bindgen: Bevy, custom engines | The bridge ([Rust](#rust)) |
| GameMaker (HTML5 export) | The bridge ([GameMaker](#gamemaker)) |
| Python through pygbag (pygame) | The bridge ([Python](#python-pygbag)) |
| Anything else that runs in a browser and can call JavaScript | The bridge ([the protocol](#the-protocol)) |
| Unreal Engine | Not yet: Unreal has no maintained web export ([Unreal](#unreal-engine)) |

## Step 1: Add the script

Get `nimblefox.global.js` from the latest release on GitHub, or from `node_modules/@nimblefox/sdk/dist/` after
`npm install @nimblefox/sdk`. Copy it next to the exported `index.html` and load it before the engine's own scripts:

```html
<script src="nimblefox.global.js"></script>
<!-- then the engine's loader -->
```

Put the tag in the engine's HTML template rather than the exported file, so the next export keeps it. Nimble Fox
runs games in a sandbox that reaches only the game's own files ([Hosting rules](hosting.md)), so the script must
ship with the game: loading it from a CDN fails on Nimble Fox.

The script sets two globals:

- `NimbleFoxSDK`: the whole JavaScript SDK (`mp`, `room`, `net`, `social`, `player`, `saves`, `data`,
  `achievements`, `leaderboards`, `store`, `loaded`, `version`). A JavaScript engine calls it directly.
- `NimbleFoxBridge`: the same SDK as text, for engines that can't hold JavaScript objects.

## Step 2: Declare what the game uses

Put `nimblefox.json` (leaderboards, achievements, player services) and `multiplayer.json` (rooms) next to
`index.html`, as [Publishing](publishing.md) describes. A game without a multiplayer or leaderboard section needs neither file.

## Step 3: Call the SDK

Through the bridge, every call is three strings and a number. Write a small wrapper in the engine's language that
turns them into the engine's own calls and callbacks: [Godot's](../packages/godot/addons/nimblefox/nimblefox.gd)
is a complete example in about 240 lines.

## Step 4: Send the ready signal and publish

Call `loaded` once the first screen can be played (`NimbleFoxBridge.request(0, "", "loaded", "[]")`). Then publish
with `npx nimblefox deploy` from the folder with `index.html` ([Publishing](publishing.md)).

## The protocol

```text
NimbleFoxBridge.request(id, target, method, argsJson)   call target.method(...args)
NimbleFoxBridge.listen(sub, target, event)              hear an event until unlisten(sub)
NimbleFoxBridge.unlisten(sub)
NimbleFoxBridge.release(handle)                         forget a handle (a room you left)
NimbleFoxBridge.poll()                                  the oldest waiting message, or "" when none waits
NimbleFoxBridge.attach(fn)                              instead of poll: fn(json) is called for each message
```

- **`id` and `sub`** are numbers the engine picks. Each answer carries the `id` of its request, and each event the
  `sub` of its listen. Answers arrive later, often in a later frame, and not always in order: match them by `id`.
- **`target`** is a part of the SDK: `mp`, `room`, `net`, `social`, `player`, `saves`, `data`, `achievements`,
  `leaderboards` or `store`, or a handle such as `"#1"`. An empty target calls the SDK's own functions (`loaded`).
- **`method`** is a method's name, or a field's name to read that field (`request(3, "saves", "status", "[]")`).
- **`argsJson`** is a JSON array of the arguments. A method that takes a function can't be called through the bridge.
- **`poll` or `attach`.** An engine that can call into its own code from JavaScript attaches a function once.
  Any other engine calls `poll()` until it returns `""`, once each frame. Until an engine attaches,
  answers and events wait for `poll()`, at most the last 1000.

The messages are JSON:

```json
{"id": 1, "ok": true, "value": {"rank": 3, "best": 4200, "isBest": true}}
{"id": 2, "ok": false, "error": {"code": "RATE_LIMITED", "message": "…", "retryable": true, "retryAfterMs": 1500}}
{"sub": 7, "args": [{"pid": "p_3k", "name": "Quiet Otter"}]}
```

- **Handles.** A value with methods, such as a room, arrives as `{"$handle": "#1", "props": {…its plain fields}}`.
  Use `"#1"` as the target to call its methods, read its fields or listen to its events, and pass the same object
  back as an argument where a method takes the room. Call `release("#1")` when done with it.
- **Bytes** cross as `{"$bytes": "<base64>"}` both ways.
- **Events.** `listen` uses the target's `on(event, fn)`, so a room's events are the
  [multiplayer guide's](multiplayer.md). An event with a method of its own is named by that method:
  `listen(5, "store", "onPurchase")`.
- **Errors.** The SDK's codes are in [Errors](errors.md). The bridge adds its own: `UNKNOWN_TARGET`,
  `UNKNOWN_METHOD`, `BAD_HANDLE` (a released or unknown handle), `BAD_REQUEST` (arguments that aren't a JSON
  array, or the wrong arguments) and `BAD_VALUE` (an answer JSON can't hold).

The methods and their arguments are the JavaScript SDK's. Their types are in `@nimblefox/sdk`'s `.d.ts` files, and
each feature's guide lists them: [Multiplayer](multiplayer.md), [Leaderboards](leaderboards.md),
[Saves](saves.md), [Players and achievements](players-and-achievements.md), [In-game purchases](store.md).

| Do this | Request |
| --- | --- |
| Ready signal | `request(id, "", "loaded", "[]")` |
| Submit a score | `request(id, "leaderboards", "submit", '["best", 4200]')` |
| Read a board | `request(id, "leaderboards", "get", '["best"]')` |
| Load and save | `request(id, "saves", "load", "[]")`, `request(id, "saves", "save", '[{"level": 3}]')` |
| Who is playing | `request(id, "player", "get", "[]")` |
| Unlock an achievement | `request(id, "achievements", "unlock", '["first-win"]')` |
| Quick play | `request(id, "mp", "quickPlay", '[{"mode": "duel"}]')` → a room handle |
| Send to the room | `request(id, "#1", "send", '["move", {"x": 3}]')` |
| Hear the room | `listen(sub, "#1", "message")` |
| Buy an item | `request(id, "store", "buy", '["gems_100"]')` |

## JavaScript engines

Call the SDK directly. With a bundler, `import { leaderboards, saves, mp } from "@nimblefox/sdk"`. Without one,
ship `nimblefox.js` (an ES module, in the release's browser zip) and import it by relative path, or load
`nimblefox.global.js` and use `NimbleFoxSDK`:

```js
const { leaderboards, loaded } = NimbleFoxSDK;
await leaderboards.submit("best", 4200);
loaded();
```

In **Construct 3**, add `nimblefox.js` to the project's Scripts folder and import it from a script file, or call
`NimbleFoxSDK` from a script block after adding the `<script>` tag to the exported `index.html`. In **GDevelop**,
add the tag to the exported `index.html` and call `NimbleFoxSDK` from JavaScript code events.

## C and C++ (through Emscripten)

Declare the bridge with `EM_JS` and poll it each frame:

```c
#include <emscripten.h>
#include <stdlib.h>

EM_JS(void, nf_request, (int id, const char* target, const char* method, const char* args), {
  NimbleFoxBridge.request(id, UTF8ToString(target), UTF8ToString(method), UTF8ToString(args));
});
EM_JS(void, nf_listen, (int sub, const char* target, const char* event), {
  NimbleFoxBridge.listen(sub, UTF8ToString(target), UTF8ToString(event));
});
EM_JS(char*, nf_poll, (void), {
  const json = NimbleFoxBridge.poll();
  return json ? stringToNewUTF8(json) : 0;  // the caller frees it
});

void nf_frame(void) {
  for (char* json; (json = nf_poll()); free(json)) {
    /* parse json with the game's JSON library; match "id" or "sub" */
  }
}
```

Link with `-sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=$stringToNewUTF8` and add the `<script>` tag to the shell file
(`--shell-file`). Turn threads off (no `-pthread`): Nimble Fox's sandbox has no cross-origin isolation.

## Rust

With `wasm-bindgen`, declare the bridge and poll it each frame:

```rust
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = NimbleFoxBridge)]
    fn request(id: u32, target: &str, method: &str, args_json: &str);
    #[wasm_bindgen(js_namespace = NimbleFoxBridge)]
    fn listen(sub: u32, target: &str, event: &str);
    #[wasm_bindgen(js_namespace = NimbleFoxBridge)]
    fn poll() -> String;
}

fn nimblefox_frame() {
    loop {
        let json = poll();
        if json.is_empty() { break; }
        // serde_json::from_str(&json): match "id" or "sub"
    }
}
```

In Bevy, run `nimblefox_frame` as a system each frame. Add the `<script>` tag to the page that loads the wasm,
before the wasm loader.

## GameMaker

Make an extension for the HTML5 target with two JavaScript files: `nimblefox.global.js` and this one,
`nimblefox_gm.js`. Add each function to the extension with string or real arguments as shown:

```js
function nf_request(id, target, method, argsJson) { NimbleFoxBridge.request(id, target, method, argsJson); }
function nf_listen(sub, target, event) { NimbleFoxBridge.listen(sub, target, event); }
function nf_poll() { return NimbleFoxBridge.poll(); }
```

Poll in a persistent object's Step event:

```gml
var msg = nf_poll();
while (msg != "") {
    var m = json_parse(msg);
    // m.id answers a request, m.sub is an event
    msg = nf_poll();
}
```

Build arguments with `json_stringify([ "best", score ])`.

## Python (pygbag)

pygbag builds pygame games for the web. Add the `<script>` tag to its template (`--template`), then reach the
bridge through `platform.window`:

```python
import json, platform

bridge = platform.window.NimbleFoxBridge
bridge.request(1, "leaderboards", "submit", json.dumps(["best", 4200]))

# each frame, in the game's async loop
while (msg := bridge.poll()) != "":
    m = json.loads(msg)
```

## Unreal Engine

Unreal can't run on a Nimble Fox game page today. Epic removed the HTML5 export in Unreal 4.24, and Unreal 5 has no
maintained web export. Native desktop builds are coming to Nimble Fox; Unreal games will use the SDK through them.

## Writing a wrapper

An agent adding the SDK to an engine should keep the bridge's shape and add only what makes it natural in that
language:

1. One call that sends a request with a fresh `id` and returns the engine's own promise, coroutine or callback.
2. One poll each frame (or one attached function) that resolves the waiting call by `id` and calls the listener
   by `sub`.
3. A result type with `ok`, `value`, `code`, `message`, `retryable` and `retryAfterMs`.
4. A handle type for rooms that calls `request`, `listen` and `release` with its `"#n"`.
5. Typed helpers for the calls the game uses, such as `submit_score` and `quick_play`.

Outside a browser (in the editor, or a desktop build), there is no bridge: answer every call `UNAVAILABLE` so the
game keeps running, as the Godot addon does.
