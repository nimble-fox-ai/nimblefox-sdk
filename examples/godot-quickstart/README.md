# Godot quickstart

A Godot 4.4+ web game with a room anyone joins by Quick play, a "best" leaderboard and a save, through the
Nimble Fox addon.

1. Copy `packages/godot/addons/nimblefox` into this folder as `addons/nimblefox`.
2. Open the project in Godot 4.4 or newer.
3. Export with the **Web** preset (threads off): it writes `build/index.html` beside `build/nimblefox.json` and
   `build/multiplayer.json`.
4. In `build/`, try it locally with `npx nimblefox dev`, then upload it with `npx nimblefox deploy`.

Run in the editor, calls answer `UNAVAILABLE` and saves stay in memory, so the game still plays.
