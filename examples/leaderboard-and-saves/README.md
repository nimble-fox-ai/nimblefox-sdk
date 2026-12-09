# Leaderboard and saves

Tap Ten, a single-player game: tap the dot as often as you can in ten seconds. It keeps the player's best score and
rounds played, posts each round's score to a leaderboard and shows the top 10.

It shows:

- `saves.load()` and `saves.save()`: the player's progress, kept in their Nimble Fox account when they're signed in
  and on their device otherwise, with `saves.status` for where it is;
- `leaderboards.submit("best", score)` and `leaderboards.get("best", { count: 10 })`, on the board `nimblefox.json`
  declares in `social.leaderboards`;
- the ready signal sent by the game once its save has loaded: `<meta name="nimble-loaded" content="manual">` and
  `loaded()`, once.

Outside Nimble Fox it still plays: saves run in memory for the page (`saves.local`), and the leaderboard calls reject
with `UNAVAILABLE`, which the game shows.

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

Open the page it prints. `dev` answers saves and leaderboards in memory for one local player, from this folder's
`nimblefox.json`: reload the page and your progress is still there until `dev` stops.

## Check it

```sh
npx nimblefox test
```

It runs the game in headless Chrome at phone and desktop sizes and fails on any console error or request to another
host.

## Deploy it

```sh
npx nimblefox deploy
```

It prints the game's play link. `package.json` and this README stay out of the upload. A board's rules (an `id`, an
`order`, `bounds`, and the optional `format` and `perSecond`) are in
[nimblefox.schema.json](../../schemas/nimblefox.schema.json).
