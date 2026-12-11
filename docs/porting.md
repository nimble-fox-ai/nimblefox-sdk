# Converting an existing game

This guide converts a game you already have so it runs on Nimble Fox, with its online features on Nimble Fox's
services. It is written so that you can hand it to a coding agent: point the agent at this file and ask it to
convert the game. Each step says what to do and how to check it.

The guiding rule: **change only what the platform needs.** Don't rewrite or redesign the game. Keep the original
build working by putting each platform behind an interface, and say what you changed.

## Before you start

Read these first, or have your agent read them:

- [Hosting rules](hosting.md): the sandbox, file types and size limits.
- [What works where](../README.md#what-works-where): which features each kind of build gets today.

Pick the target:

- **A game that builds for the web** (JavaScript or TypeScript, Phaser, Three.js, PixiJS, Babylon.js, Construct,
  GDevelop, GameMaker HTML5, C or C++ through Emscripten, Rust, pygame through pygbag): target an HTML5 build. It
  gets everything: multiplayer, leaderboards, saves and the ready signal. An engine that isn't JavaScript calls the
  SDK through the [engine bridge](engines.md).
- **An Unreal game**: Unreal has no maintained web export, so it can't run on Nimble Fox until native desktop
  builds come.
- **A Godot 4.3+ game**: target a web export with threads off, and call Nimble Fox through the
  [Godot addon](godot.md). It gets everything an HTML5 game gets. Godot's `user://` files don't last on Nimble Fox:
  move saves to `NimbleFox.saves_load()` and `saves_save()`.
- **A Unity game**: target a Unity WebGL build. Today it gets multiplayer (`com.nimblefox.multiplayer`), in-game
  purchases (`com.nimblefox.purchasing`), saves through `PlayerPrefs` and the ready signal. Leaderboards, player
  services and `NimbleFoxSaves` (`com.nimblefox.platform`) work once Nimble Fox's next release lets Unity builds use
  them: put them behind the platform interface of step 4 now, and catch their errors.
- **A native-only game** (C++ engines, desktop-only builds): native desktop builds are coming to Nimble Fox but
  aren't available yet. If the engine can export to the web, use that.

## Step 1: Get a web build that runs

1. Build the game for the web without any other change. For Godot 4, use a single-threaded export (*Thread
   Support* off); for Unity, a WebGL build with **Compression Format** set to **Disabled**.
2. Make the build folder: `index.html` at its root and every file it loads beside it, with relative paths
   (`assets/x.png`, never `/assets/x.png`; in Vite, `base: './'`).
3. Run `npx nimblefox test` in the project folder. Fix every file it refuses (type, size, name) and note every
   request it reports to another host: those are your inventory's first entries.

Check: the game starts in `npx nimblefox dev` and plays alone.

## Step 2: Inventory the online services

Search the code for everything that talks to the outside world or a platform. List each finding with its file,
what the game uses it for, and what happens when it fails. Typical things to search for:

| Look for | Examples |
| --- | --- |
| Platform SDKs | Steamworks (`SteamAPI`, `SteamUserStats`, `SteamMatchmaking`, `SteamNetworking`), Epic Online Services, GOG Galaxy, console SDKs |
| Networking libraries | Photon (PUN, Fusion, Quantum), Mirror, Fish-Net, Netcode for GameObjects, Colyseus, Socket.IO, raw `WebSocket`, WebRTC, PeerJS |
| Backends | Firebase, Supabase, PlayFab, GameSparks, Nakama, AWS Amplify, your own REST API |
| Storage | `localStorage`, `sessionStorage`, IndexedDB (including through libraries like localForage), `PlayerPrefs`, cookies, files |
| Network calls | `fetch`, `XMLHttpRequest`, `UnityWebRequest`, `HttpClient`, `navigator.sendBeacon`, `EventSource` |
| Outside content | Scripts, fonts, pictures or sounds from a CDN; Google Fonts; analytics, ad networks, crash reporting |
| Account and payments | Logins, OAuth, payment SDKs, in-app purchase plugins |

Check: every entry in the list has a decision from Step 3.

## Step 3: Decide what each service becomes

Use this table. A feature with no row in it is either kept as it is (it needs no network) or switched off in the
Nimble Fox build.

| The game uses | On Nimble Fox |
| --- | --- |
| Steam/EOS lobbies, matchmaking, Photon rooms, Mirror or Netcode sessions | [Rooms](multiplayer.md): `mp.quickPlay`, `mp.createRoom`, `mp.joinRoom`, `mp.listRooms` |
| Invite a friend, join by code, rich presence join | `room.copyInvite()` / `room.shareInvite()`, `room.code`, and `session.launch.room` on start |
| Lobby data, room properties | `meta` on `mp.createRoom` and `room.setMeta`, filtered with `where` |
| Peer-to-peer or relayed messages (Steam P2P, Photon `RaiseEvent`, Mirror messages, RPCs) | `room.send(type, data, {to})` and `room.on("event")` |
| Each player's own synced state (position, animation, a player's `SyncVar`s) | `room.setMine(patch)` and `room.getState(pid)` |
| Game state owned by the host or master client (room custom properties, server-owned `SyncVar`s, `NetworkVariable`s) | `room.setShared(key, value)`, `room.getShared(key)`, `room.setSharedIf` for compare-and-set |
| Master client / host migration | Automatic: `room.on("host")`; keep host decisions in shared keys |
| Host-authoritative turn-based game | A `turns-live` mode: players send moves to the host, and the host's game checks them and writes the state ([example](multiplayer.md#turn-based-games)) |
| Real-time action with a dedicated server | A `sync` mode with the host's game as the authority. Not cheat-proof: fine for co-op and friendly play |
| Deterministic lockstep or rollback (fighting games, RTS) | A `lockstep` mode with `lockstep.start` and `NFixed` math |
| Interpolation, client prediction | `Interpolator`, `NetPredictor`, `createMovementModel` |
| Match start, ready check, results | `room.setReady`, `room.start`, `room.endMatch({winner, scores})`, `room.on("match")`, `room.playAgain` |
| Kick, ban, report, block | `room.kick`, `room.report`, `mp.block` |
| Persistent world servers | [Persistent servers](multiplayer.md#persistent-servers) in `multiplayer.json` |
| Leaderboards (Steam, EOS, PlayFab, Firebase, your API) | [`leaderboards.submit` and `leaderboards.get`](leaderboards.md), boards in `nimblefox.json` |
| Leaderboard details (ghost data, extra fields) | `meta`, a JSON object of at most 1,024 bytes |
| Achievements (Steam, EOS, PlayFab) | [`achievements.unlock` and `achievements.progress`](players-and-achievements.md), declared in `nimblefox.json` (preview) |
| Stats that unlock achievements | `achievements.progress(id, value)` with a `goal` |
| Stats kept for the player | `data.set` / `data.get` (preview), or the save |
| Cloud saves (Steam Cloud, EOS storage, PlayFab, Firebase) | [`saves.load` and `saves.save`](saves.md) |
| `localStorage` | Usually nothing to change: it's kept as the save for games published with the CLI ([details](saves.md#localstorage)) |
| IndexedDB, localForage, files | `saves`: IndexedDB isn't available in the frame |
| Unity `PlayerPrefs` | Nothing to change: kept for signed-in players once the game calls `PlayerPrefs.Save()` |
| User identity, display name | `player.get()` (preview) or `session.player` from `mp.init()`; names are generated, never usernames |
| Login screens, OAuth, email sign-up | Remove. Use `player.signIn()` (preview) where you need a signed-in player |
| In-app purchases (Steam microtransactions, Unity IAP, other stores) | [`store`](store.md) (preview, set up on request), or switch off |
| Analytics, ads, crash reporting, remote config | Remove, or switch off in the Nimble Fox build: the sandbox blocks them. The owner sees plays and players in Nimble Fox's creator stats |
| Scripts, fonts or assets from a CDN | Download into the build and load them by relative path |
| Your own game server or REST API | Move its logic into the host's game, or keep the data in the build. Calls to other hosts are blocked |
| Voice chat, text chat UI | Players chat from the page around the game; the game hears it with `room.on("chat")`. No voice |

Choose a multiplayer architecture per mode ([choosing](multiplayer.md#choosing-an-architecture)):

- The original has a host or master client that decides, and players own their own avatars: `sync`.
- The original is turn-based and the host (or server) validates each move: `turns-live`, with the host's game as the
  referee.
- The original relays every input and simulates deterministically: `lockstep`.
- The original is peer-to-peer through a relay (Steam P2P, Photon): `sync` rooms; map each message type to
  `room.send` and each player's replicated state to `room.setMine`.

## Step 4: Put each service behind an interface

Keep the original build working. For each service, define a small interface that the game calls, with one
implementation per platform, chosen at build time.

```ts
// online.ts: what the game needs, in its own words.
export interface Online {
  start(): Promise<{ available: boolean }>;
  hostRoom(): Promise<string | null>; // a code to show, or null
  joinRoom(code: string): Promise<void>;
  sendMove(move: unknown): void;
  onMove(handler: (from: string, move: unknown) => void): void;
  submitScore(score: number): Promise<void>;
}
```

```ts
// online-nimblefox.ts
import { mp, room } from "@nimblefox/sdk/multiplayer";
import { leaderboards } from "@nimblefox/sdk/leaderboards";
import type { Online } from "./online";

export const online: Online = {
  async start() {
    const session = await mp.init();
    if (session.available && session.launch?.room) await mp.joinRoom(session.launch.room).catch(() => {});
    return { available: session.available };
  },
  async hostRoom() {
    await mp.createRoom({ mode: "duel" });
    return room.code ?? null;
  },
  async joinRoom(code) {
    await mp.joinRoom(code);
  },
  sendMove(move) {
    room.send("move", move);
  },
  onMove(handler) {
    room.on("event", ({ type, from, data }) => {
      if (type === "move") handler(from, data);
    });
  },
  async submitScore(score) {
    await leaderboards.submit("best", score).catch(() => {});
  },
};
```

Select the implementation with a build flag, so the other platform's code isn't in the bundle:

- **Vite:** `import.meta.env.VITE_PLATFORM === "nimblefox"`, or an alias in `vite.config` that points `./online` at
  `online-nimblefox.ts`. Build with `VITE_PLATFORM=nimblefox vite build`.
- **webpack, esbuild, Rollup:** a `define` (`__NIMBLEFOX__`) or an alias.
- **Unity:** a scripting define symbol, such as `NIMBLEFOX`, in **Player Settings → Scripting Define Symbols**,
  with `#if NIMBLEFOX` around the platform code. Keep Steamworks or other native plugins out of the WebGL build.
- **Godot:** a custom feature tag in the web export preset, checked with `OS.has_feature("nimblefox")`.

Check: the original build still builds and behaves as before.

## Step 5: Write the manifests

Next to `index.html` (or in the project folder when you deploy with the CLI):

- `nimblefox.json`: `format`, `runtime`, `orientation`, the boards in `social.leaderboards`, and `"player": true`
  with `achievements` if you use them. See [Publishing](publishing.md#nimblefoxjson).
- `multiplayer.json` if the game plays online: `format` 1, `sdk` `"2.0.0"`, a top-level `architecture`, `solo`,
  and one mode per way to play. Mode IDs are 1 to 64 letters, digits, `_`, `:` or `-`. See
  [multiplayer.json](multiplayer.md#multiplayerjson). Leave out `ranked`, `validator`, `quickPlay` and `social`:
  uploads refuse them.
- `nimblefox-store.json` only if Nimble Fox has set up the store for your game.

Map the original's identifiers: Steam achievement API names and leaderboard names become `id`s, so make them match
the ID rules and keep a table of old to new names in your code.

## Step 6: Remove what the sandbox blocks

The published game reaches only its own files ([the sandbox](hosting.md#the-sandbox)). In the Nimble Fox build:

1. Download every script, font, picture and sound loaded from another host into the build, and load it by a
   relative path.
2. Remove or switch off analytics, ads, crash reporting, remote config and any call to your own servers.
3. Replace IndexedDB with `saves` (or `localStorage`).
4. Replace `<form>` submits with click and Enter handlers.
5. Load workers from blobs, not from files, and remove service workers.
6. Make sure WebAssembly is single-threaded: no `SharedArrayBuffer`.

Check: `npx nimblefox test` reports no request to another host and no refused file.

## Step 7: Send the ready signal

The game's frame takes no input until the game says its first screen can be played. Each signal counts as a play.

- Call `loaded()` (from `@nimblefox/sdk`) once, when the title screen or first playable screen shows.
- If the game loads a save or shows a loading screen first, add
  `<meta name="nimble-loaded" content="manual">` to `index.html`.
- If the game uses multiplayer, `mp.init()` sends the signal when it settles; call `mp.loaded()` only if the first
  screen shows sooner. Never send it twice by hand.
- From an engine that can't import the SDK, post it yourself: `parent.postMessage({type: "nimble-loaded"}, "*")`.
- Unity WebGL uploads need nothing: Nimble Fox's player sends it after the first frame.

## Step 8: Handle "not available"

Every SDK call works outside Nimble Fox, but some answer "not here". The game must stay playable:

- `mp.init()` answers `available: false` on a plain local page and when online play is off: show the single-player
  menu, hide online buttons.
- Leaderboard calls reject with `UNAVAILABLE` or `NO_ANSWER`: catch them and play on.
- `saves` and player services fall back to memory with `local: true`.
- `store.available` is false: hide the shop.
- In multiplayer, handle a host leaving (`room.on("host")`), a player leaving mid-match (`room.on("leave")`) and the
  room closing (`room.on("closed")`).

## Step 9: Test

1. `npx nimblefox dev`, then play the game alone, and with two browser tabs for multiplayer (each tab is a player).
   Try an invite link in the second tab, a player leaving, and the host leaving.
2. Reload mid-game: the save comes back, and a seated player can rejoin from `session.launch.resume`.
3. `npx nimblefox test`, and `npx nimblefox test --players 3` for a game of three or more.
4. Build the original platform's version too, and check it still works.

## Step 10: Deploy

```sh
npx nimblefox deploy
```

`deploy` prints the play link (and, without a sign-in, a claim link for the game's person to keep it). Open the link
in two separate browser sessions, such as a normal and a private window, to play together for real. Run `deploy`
again from the same folder to release each new version.

Unity WebGL builds are uploaded on [nimblefox.ai](https://nimblefox.ai) instead ([Unity](unity.md#publishing-a-unity-webgl-build)).

## Checklist

- [ ] The web build runs from `index.html` with relative paths, and every file type and size is allowed.
- [ ] Every online service is listed, with a decision: mapped to the SDK, kept (no network), or switched off.
- [ ] Each service sits behind an interface; a build flag picks the Nimble Fox implementation; the original build
      still works.
- [ ] No request to another host: CDN files are in the build; analytics, ads and own servers are off.
- [ ] No IndexedDB, no `<form>` submits, no file-based or service workers, no `SharedArrayBuffer`.
- [ ] `nimblefox.json` declares the leaderboards (and `"player": true` with achievements, if used).
- [ ] `multiplayer.json` is valid: `format` 1, `sdk` `"2.0.0"`, `sync`, `turns-live` or `lockstep` modes, none of
      `ranked`, `validator`, `quickPlay` or `social`.
- [ ] The ready signal is sent once, when the first screen can be played, with the `manual` meta tag if the game
      loads first.
- [ ] Saves load before the first save, and a failed load shows a retry instead of starting over.
- [ ] The game plays alone wherever online play, boards or the store aren't available.
- [ ] Multiplayer handles invites, host changes, players leaving and the room closing; host decisions live in shared
      keys.
- [ ] Leaderboard `meta` holds no player ID or name; the game asks no one for passwords.
- [ ] `npx nimblefox test` passes, with `--players` for multiplayer.
- [ ] `npx nimblefox deploy` printed a play link, and the game works there in two browser sessions.
- [ ] You have told the game's owner what you changed.
