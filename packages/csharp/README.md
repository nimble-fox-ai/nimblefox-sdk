# NimbleFox.Multiplayer

The C# core of the [Nimble Fox](https://nimblefox.ai) multiplayer SDK: `Mp` and `Room` with the same API as the
JavaScript SDK, the wire protocol, lockstep and rollback, client-side prediction, movement models and clock sync.
It targets .NET Standard 2.1 and has no dependencies.

```sh
dotnet add package NimbleFox.Multiplayer
```

For a Unity game, install the Unity package `com.nimblefox.multiplayer` instead. It carries this same core plus
the WebGL bridge that connects it to the page:

```
https://github.com/nimble-fox-ai/nimblefox-sdk.git?path=packages/unity/com.nimblefox.multiplayer#v2.1.0
```

Use this package, from the `.nupkg` on each GitHub release, to share game logic with other .NET code, to write tests, or to connect the core to another
host through `IMpPort`.

## Example

```csharp
using System.Threading.Tasks;
using NimbleFox.Multiplayer;

public static class Online
{
    public static async Task Start()
    {
        Room.OnReady += info => System.Console.WriteLine("In room " + Room.Code);
        Room.OnEvent += e => System.Console.WriteLine(e.Type + " from " + e.From);

        MpSession session = await Mp.InitAsync();
        if (!session.Available) return; // play alone

        try
        {
            await Mp.QuickPlayAsync("arena");
        }
        catch (NimbleException e)
        {
            System.Console.WriteLine("Couldn't join: " + e.Code + (e.Retryable ? " (retry later)" : ""));
        }
    }
}
```

With no port attached, `Mp.InitAsync()` answers `Available` false at once. Attach a port with `Mp.Attach(port)`,
pass the page's messages to `Mp.Receive(json)`, and call `Mp.Tick()` regularly on the same thread.

## Documentation

- [C#](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/csharp.md): the names, and connecting the core
- [Multiplayer](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/multiplayer.md): rooms, matches,
  hosts and shared state
- [Unity](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/unity.md)
- [Errors](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/errors.md)

## License

MIT, © Nimble Fox Oy.
