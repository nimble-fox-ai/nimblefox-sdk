# Turn-based cards: a host-authoritative game

Suit or Number, a card game for 2 to 4 players: play a card of the same suit or number as the top card, or draw; the
first to empty their hand wins. The host's game deals, checks every move and decides the winner; the room only
relays messages. This is how a peer-to-peer game with a host (one built on a relay such as EOS's or Steam's) ports to
Nimble Fox, and the top of `main.js` maps each part.

It shows:

- a `turns-live` mode whose host starts each match (`"start": "host"`, `room.start()`);
- the host's state kept in the host's page: the public table with `room.setShared("table", …)`, and each player's
  hidden hand sent to that player only with `room.send("hand", cards, { to: "player", playerId })`;
- guests' moves sent to the host with `room.send("move", move, { to: "host" })`, which the host checks;
- `room.endMatch({ winner })`, every player's `room.on("match")` with the standings, and the host's
  `room.playAgain()`;
- what happens when a player or the host leaves mid-match (`room.on("leave")`, `room.on("host")`);
- with no rooms available, practice against a bot with the same host code (`"solo": "bots"`).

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

Open the page it prints and press **Create room**. Open it again in a second tab and join with the room's code (or
open the invite link it prints). Switch back to the first tab, the host's, and press **Start**. Each tab is a player;
a tab in the background waits until it is shown.

## Check it

```sh
npx nimblefox test
```

It runs the game in headless Chrome at phone and desktop sizes, then has two copies create and join a room, start the
match and check that the host's state reaches the other player.

## Deploy it

```sh
npx nimblefox deploy
```

It prints the game's play link. `package.json` and this README stay out of the upload.
