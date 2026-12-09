# Nimble Fox Platform for Unity

Player identity, sign-in, saves, per-game data, achievements, leaderboards and the ready signal, for Unity WebGL
games played on [Nimble Fox](https://nimblefox.ai). Multiplayer is in `com.nimblefox.multiplayer`, in-game purchases
in `com.nimblefox.purchasing`.

```csharp
using NimbleFox.Platform;

var me = await NimbleFoxPlayer.GetAsync();
var result = await NimbleFoxLeaderboards.SubmitAsync("best", score);
var board = await NimbleFoxLeaderboards.GetAsync("best", "global", 10);
var save = await NimbleFoxSaves.LoadAsync();          // JSON text, or null
await NimbleFoxSaves.SaveAsync(JsonUtility.ToJson(progress));
var unlocked = await NimbleFoxAchievements.UnlockAsync("first_win");
```

Calls throw `NimbleFoxException` with a `Code` when refused. In the Editor and outside a Nimble Fox page they throw
`UNAVAILABLE`, and saves stay in memory, so play mode works without a page.

Declare boards and achievements in `Assets/StreamingAssets/nimblefox.json`. See
[docs/unity.md](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/unity.md).

The package carries the Nimble Fox JS SDK's services (`Runtime/Plugins/WebGL/NimbleFoxPlatform.jspre`, generated
from `packages/js`), so the page protocols have one implementation for every engine.
