# Unity

Three Unity packages bring the SDK to Unity WebGL games:

- `com.nimblefox.multiplayer`: online play with `Mp` and `Room`, the same API as the JavaScript SDK, plus
  `NetTransform` for smooth movement and a sample game.
- `com.nimblefox.purchasing`: in-game purchases through Nimble Fox's store, named as in Unity IAP.
- `com.nimblefox.platform`: the player, sign-in, saves, per-game data, achievements and leaderboards.

They declare Unity 6000.0. The multiplayer and purchasing packages have been tested with Unity 6000.4.

## What works for Unity today

| Feature | Uploaded Unity WebGL build |
| --- | --- |
| Ready signal | Yes: Nimble Fox's player sends it once the game draws its first frame |
| Multiplayer | Yes: add `Assets/StreamingAssets/multiplayer.json` ([below](#multiplayer)) |
| In-game purchases | Preview: Nimble Fox sets up the store for a game on request |
| Saves | Yes: `PlayerPrefs` for signed-in players ([below](#saves)) |
| Leaderboards, player, data, achievements, `NimbleFoxSaves` | `com.nimblefox.platform`: coming with Nimble Fox's next release, which lets Unity builds use them. Until then calls answer `NO_ANSWER` on Nimble Fox |
| Native desktop builds and DRM | Coming |

In the Editor, every package plays alone: `Mp.InitAsync()` answers that online play isn't available, the platform
package's calls answer `UNAVAILABLE` and its saves stay in memory.

## Install

In Unity, open **Window → Package Manager**, choose **+ → Add package from git URL**, and enter:

```
https://github.com/nimble-fox-ai/nimblefox-sdk.git?path=packages/unity/com.nimblefox.multiplayer#v2.1.0
```

```
https://github.com/nimble-fox-ai/nimblefox-sdk.git?path=packages/unity/com.nimblefox.purchasing#v2.1.0
```

```
https://github.com/nimble-fox-ai/nimblefox-sdk.git?path=packages/unity/com.nimblefox.platform#v2.1.0
```

Or add them to `Packages/manifest.json`:

```json
{
  "dependencies": {
    "com.nimblefox.multiplayer": "https://github.com/nimble-fox-ai/nimblefox-sdk.git?path=packages/unity/com.nimblefox.multiplayer#v2.1.0",
    "com.nimblefox.purchasing": "https://github.com/nimble-fox-ai/nimblefox-sdk.git?path=packages/unity/com.nimblefox.purchasing#v2.1.0",
    "com.nimblefox.platform": "https://github.com/nimble-fox-ai/nimblefox-sdk.git?path=packages/unity/com.nimblefox.platform#v2.1.0"
  }
}
```

An assembly definition that uses them references `NimbleFox.Multiplayer` and `NimbleFox.Multiplayer.Unity`,
`NimbleFox.Purchasing`, or `NimbleFox.Platform`.

## Multiplayer

Put the game's [`multiplayer.json`](multiplayer.md#multiplayerjson) in `Assets/StreamingAssets/`, so the build
carries it as `StreamingAssets/multiplayer.json`: Nimble Fox reads it from there when the build is uploaded, and its
`sdk` is the package's version. Rooms then work as for any game on Nimble Fox.

The API is the JavaScript SDK's, in C# names: `mp.init()` is `Mp.InitAsync()`, `room.on("ready", …)` is
`Room.OnReady`, and so on. Read [Multiplayer](multiplayer.md) for how rooms, matches, hosts and shared state work;
[C#](csharp.md) lists the names.

```csharp
using NimbleFox.Multiplayer;
using UnityEngine;

public sealed class Online : MonoBehaviour
{
    async void Start()
    {
        MpSession session = await Mp.InitAsync();
        if (!session.Available)
        {
            Debug.Log("Playing alone: " + session.Reason);
            return;
        }
        string invited = session.Launch?.Resume?.Room ?? session.Launch?.Room;
        try
        {
            if (invited != null) await Mp.JoinRoomAsync(invited);
            else await Mp.QuickPlayAsync("arena");
        }
        catch (NimbleException e)
        {
            Debug.Log("Couldn't join: " + e.Code);
        }
    }

    void OnEnable()
    {
        Room.OnReady += OnReady;
        Room.OnEvent += OnRoomEvent;
        Room.OnMatch += OnMatch;
    }

    void OnDisable()
    {
        Room.OnReady -= OnReady;
        Room.OnEvent -= OnRoomEvent;
        Room.OnMatch -= OnMatch;
    }

    void OnReady(RoomInfo info) => Debug.Log("In room " + Room.Code + ", hosting: " + Room.IsHost);

    void OnRoomEvent(RoomEvent e) => Debug.Log(e.Type + " from " + e.From);

    void OnMatch(MatchEvent match)
    {
        if (match.Phase == "started") Room.Send("hello", null);
    }
}
```

- In a WebGL build, the package starts by itself before the first scene loads, on the page's bridge. Answers and
  events arrive on the main thread, before your `Update`.
- In the Editor, or a build outside a Nimble Fox page, `Mp.InitAsync()` answers `Available` false, and every other
  call fails with `MULTIPLAYER_OFF`. Keep the game playable alone.
- A refused call is a faulted `Task` with a `NimbleException` (`Code`, `Retryable`, `RetryAfterMs`, `Reason`,
  `Field`, `Allowed`). `Room.Send` never throws: it returns a `SendResult` with `Ok` and `Code`.
- `Mp.InitAsync()` sends the [ready signal](hosting.md#the-ready-signal) when it settles; `Mp.Loaded()` sends it
  sooner.
- `Room.CopyInviteAsync()` must run from the click itself: the page can copy only during the player's gesture.

### NetTransform

Add `NetTransform` to a GameObject that shows another player, and feed it that player's samples with
`AddSample(timeMs, position, rotation)` (or with a velocity, for smoother curves). Set `Mode` to `Owned` in a `sync`
room, where samples are player states stamped with their receive time. It draws the object between samples, a
little in the past, extrapolates for up to `ExtrapolateMs` past the newest one, and snaps when two samples are more
than `TeleportDistance` apart. `NimbleTime` keeps the room's clock (`ServerNow`, `RenderTime`, `RttMs`) while the
player is in a room.

### The sample

The package has one sample, **Friends' invite**: a private room by invite link, Ready, the host's Start, first to 3
taps, and Play again, drawn with IMGUI. Import it from the package's page in the Package Manager (**Samples →
Import**), drop `FriendsInvite` on a GameObject in an empty scene, and build for WebGL. Its mode is `duel`.

## In-game purchases

See the [package's README](../packages/unity/com.nimblefox.purchasing/README.md) and [In-game purchases](store.md).

```csharp
using NimbleFox.Purchasing;

NimbleFoxStore.OnProductsFetched += products => ShowShop(products);
NimbleFoxStore.OnPurchasePending += order => { Give(order.productId); NimbleFoxStore.ConfirmPurchase(order); };
if (NimbleFoxStore.IsAvailable) NimbleFoxStore.Connect();
```

## Saves

A Unity WebGL build's `PlayerPrefs` last between visits for a player signed in to Nimble Fox, up to 1 MB, once the
game calls `PlayerPrefs.Save()`. For a guest they last only while the game is open. A `.jslib`'s own
`localStorage` doesn't last.

`NimbleFoxSaves` in `com.nimblefox.platform` keeps one JSON save that also lasts for guests, on their device, and
is shared with the game's other builds on Nimble Fox. It works once Nimble Fox's next release lets Unity builds use
it.

## Player, leaderboards and achievements

`com.nimblefox.platform` gives a Unity game the player, per-game data, achievements and leaderboards. Declare boards
and achievements in `Assets/StreamingAssets/nimblefox.json`, as an HTML5 game does in its `nimblefox.json`
([Leaderboards](leaderboards.md), [Players and achievements](players-and-achievements.md)). These work once Nimble
Fox's next release lets Unity builds use them; until then their calls answer `NO_ANSWER` on Nimble Fox.

```csharp
using NimbleFox.Platform;

try
{
    PlayerInfo me = await NimbleFoxPlayer.GetAsync();
    SubmitResult r = await NimbleFoxLeaderboards.SubmitAsync("best", score);
    Leaderboard top = await NimbleFoxLeaderboards.GetAsync("best", "global", 10);
    AchievementResult a = await NimbleFoxAchievements.UnlockAsync("first_win");
    if (a.isNew) ShowToast("First win!");
}
catch (NimbleFoxException e) when (e.Code == "UNAVAILABLE" || e.Code == "NO_ANSWER")
{
    // Not on Nimble Fox, or not yet for Unity builds: play on.
}
```

Values the game keeps as JSON go in and out as JSON text: `NimbleFoxSaves.SaveAsync(JsonUtility.ToJson(state))`,
`NimbleFoxData.SetAsync("deck", json)`. `NimbleFoxPlatform.RequestAsync(part, method, argsJson)` reaches anything
else in the JavaScript SDK's services.

The package carries those services as `NimbleFoxPlatform.jspre`, which Unity adds to the WebGL build, so it needs
no setup.

## Publishing a Unity WebGL build

Upload a Unity WebGL build on [nimblefox.ai](https://nimblefox.ai) while signed in: drop the build folder, or its
ZIP, on the Upload page. Agents can upload through Nimble Fox's creator API
([nimblefox.ai/docs/agents](https://nimblefox.ai/docs/agents)). The `npx nimblefox` CLI publishes HTML5 builds only.

- In **Player Settings → WebGL → Publishing Settings**, set **Compression Format** to **Disabled**.
- Nimble Fox's player loads the game: the build's own `index.html` and `TemplateData` aren't used.
- Builds from Unity 2019 or older can't be uploaded.
- The game runs in the same sandbox as any web game: it can't reach other hosts, so `UnityWebRequest` to your own
  servers, and SDKs that call them, won't work ([hosting rules](hosting.md#the-sandbox)).
