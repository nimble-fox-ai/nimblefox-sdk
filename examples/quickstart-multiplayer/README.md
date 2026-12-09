# Quickstart: a real-time room

The smallest multiplayer game: each player is a dot that follows the pointer or the arrow keys, and everyone in the
room sees everyone's dot. A player creates a room and shares its code or invite link; others join by the code or open
the link.

It shows:

- `mp.init()`: whether rooms work here, and the room of an invite link the page was opened with;
- `mp.createRoom({ mode })` and `mp.joinRoom(code)`, with the error codes they reject with;
- `room.setMine()` and `room.getState()` to share each player's position (the SDK sends at most every 50 ms);
- `room.copyInvite()` from a click;
- `mp.loaded()`, the ready signal, sent once.

`multiplayer.json` declares one `sync` mode, `play`, for 1 to 8 players, whose match starts by itself.

## Files

| File | |
|---|---|
| `index.html` | The page. |
| `main.js` | The game. |
| `multiplayer.json` | The room mode. |
| `nimblefox.json` | The game's settings. |
| `nimblefox.js` | The SDK, which you copy here (below). |

## Get the SDK

A game on Nimble Fox can only load its own files, so the SDK ships inside the game's folder:

```sh
npm install
npm run copy-sdk
```

That copies `nimblefox.js` from `@nimblefox/sdk` (or, inside this repository, from `packages/js/dist` after
`npm run build` at the root). Or download it:

```sh
curl -o nimblefox.js https://cdn.jsdelivr.net/npm/@nimblefox/sdk@2/dist/nimblefox.js
```

## Run it

```sh
npx nimblefox dev
```

Open the page it prints, press **Create room**, then open the page again in a second tab and join with the code (or
open the invite link it prints). Each tab is a player. Opened from a plain web server, the game plays alone.

## Check it

```sh
npx nimblefox test
```

It runs the game in headless Chrome at phone and desktop sizes, then has two copies play in one room and checks that
each one's state reaches the other.

## Deploy it

```sh
npx nimblefox deploy
```

It prints the game's play link. `package.json` and this README stay out of the upload.
