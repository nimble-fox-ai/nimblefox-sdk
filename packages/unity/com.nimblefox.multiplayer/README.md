# Nimble Fox Multiplayer for Unity

Online play for Unity WebGL games on [Nimble Fox](https://nimblefox.ai): `Mp` and `Room`, the same API as the
JavaScript SDK, with the C# core, the WebGL bridge, the network pump, `NetTransform` and a sample game.

The package declares Unity 6000.0 and has been tested only with Unity 6000.4.

**Availability.** Nimble Fox doesn't accept multiplayer from uploaded Unity WebGL builds yet. This package is here
for when it does, and for Unity games built in Nimble Fox. You can build against it today: in the Editor, and outside
a Nimble Fox page, `Mp.InitAsync()` answers that online play isn't available, and your game plays alone.

## Install

In **Window → Package Manager**, choose **+ → Add package from git URL** and enter:

```
https://github.com/nimble-fox-ai/nimblefox-sdk.git?path=packages/unity/com.nimblefox.multiplayer#v2.1.0
```

An assembly definition that uses the package references `NimbleFox.Multiplayer` (the core: `Mp`, `Room`) and
`NimbleFox.Multiplayer.Unity` (`NetTransform`, `NimbleTime`).

## Use

```csharp
using NimbleFox.Multiplayer;
using UnityEngine;

public sealed class Online : MonoBehaviour
{
    async void Start()
    {
        MpSession session = await Mp.InitAsync();
        if (!session.Available) return; // play alone
        string invited = session.Launch?.Resume?.Room ?? session.Launch?.Room;
        try
        {
            if (invited != null) await Mp.JoinRoomAsync(invited);
            else await Mp.CreateRoomAsync(new CreateRoom { Mode = "duel" });
        }
        catch (NimbleException e)
        {
            Debug.Log("Couldn't join: " + e.Code);
        }
    }

    void OnEnable() => Room.OnEvent += OnRoomEvent;
    void OnDisable() => Room.OnEvent -= OnRoomEvent;
    void OnRoomEvent(RoomEvent e) => Debug.Log(e.Type + " from " + e.From);
}
```

- In a WebGL build, the package starts by itself before the first scene loads. Answers and events arrive on the main
  thread, before your `Update`.
- Your game draws every screen: menu, room code, players, Start, Match over. The page draws nothing for multiplayer.
- `Room.CopyInviteAsync()` must run from the click itself.
- `NetTransform` draws another player's object between its samples (`AddSample`), with extrapolation and snapping.

## Sample

**Friends' invite**: a private room by invite link, Ready, the host's Start, first to 3 taps, and Play again, drawn
with IMGUI. Import it from this package's page in the Package Manager (**Samples → Import**), drop `FriendsInvite` on
a GameObject in an empty scene, and build for WebGL. Its `multiplayer.json` needs a mode with the ID `duel`.

## Documentation

- [Unity](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/unity.md)
- [Multiplayer](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/multiplayer.md)
- [C# names](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/csharp.md)
- [Errors](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/errors.md)

## License

MIT, © Nimble Fox Oy.
