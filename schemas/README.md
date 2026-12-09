# JSON schemas

JSON Schemas (draft 2020-12) for the files a game on Nimble Fox ships beside its `index.html`:

| File | Schema |
|---|---|
| `nimblefox.json`: settings, leaderboards, player services and achievements | [nimblefox.schema.json](nimblefox.schema.json) |
| `multiplayer.json`: online play, for an uploaded HTML5 game | [multiplayer.schema.json](multiplayer.schema.json) |
| `nimblefox-store.json`: in-game items and coins | [nimblefox-store.schema.json](nimblefox-store.schema.json) |

## Using them

Name the schema in the file's `"$schema"` key, and editors that read JSON Schema (VS Code, JetBrains IDEs and others)
complete keys and flag mistakes as you type. Nimble Fox ignores the key.

```json
{
  "$schema": "https://raw.githubusercontent.com/nimble-fox-ai/nimblefox-sdk/main/schemas/nimblefox.schema.json",
  "format": 1,
  "runtime": "html5",
  "orientation": "both"
}
```

```json
{
  "$schema": "https://raw.githubusercontent.com/nimble-fox-ai/nimblefox-sdk/main/schemas/multiplayer.schema.json",
  "format": 1,
  "sdk": "2.0.0",
  "architecture": "sync",
  "solo": "solo",
  "modes": [{ "id": "play", "architecture": "sync", "minPlayers": 1, "maxPlayers": 8, "label": "Play" }]
}
```

```json
{
  "$schema": "https://raw.githubusercontent.com/nimble-fox-ai/nimblefox-sdk/main/schemas/nimblefox-store.schema.json",
  "products": [
    { "key": "golden_hat", "title": "Golden hat", "description": "A golden hat for your fox.", "type": "nonConsumable", "eur": "2.00" }
  ]
}
```

A validator can use them too, such as `ajv` with its draft 2020-12 build.

## Nimble Fox's checks decide

These schemas describe the rules as closely as JSON Schema can, but Nimble Fox's own checks, when you upload a build
(and `npx nimblefox test` and `dev` before that), are what count. Some rules can't be written in JSON Schema, and
each schema's descriptions name them: unique ids, `min` at most `max`, `minPlayers` at most `maxPlayers`, ghost
tracks that name a leaderboard, the word filter on labels and names, and price ranges written as text. A file that
passes the schema can still be refused there; the refusal names the first field that broke a rule.

`multiplayer.schema.json` describes what an uploaded HTML5 game may declare: relay rooms (`sync`, `turns-live`,
`lockstep`) through the page's bridge, with no `ranked`, `validator`, `quickPlay` or `social`.
