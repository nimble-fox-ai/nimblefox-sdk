# C#

`NimbleFox.Multiplayer` is the C# core of the multiplayer SDK: `Mp` and `Room` with the same API as the JavaScript
SDK, the wire protocol, lockstep, client-side prediction, movement models and clock sync. It targets .NET Standard
2.1 and has no dependencies, not even on Unity.

Download `NimbleFox.Multiplayer.<version>.nupkg` from the [GitHub release](https://github.com/nimble-fox-ai/nimblefox-sdk/releases)
into a folder named `packages`, then add it from there (it isn't on nuget.org yet):

```sh
dotnet add package NimbleFox.Multiplayer --source ./packages
```

In Unity, use the [`com.nimblefox.multiplayer`](unity.md) package instead: it carries the same core, plus the WebGL
bridge that connects it to the page. Use the .NET package to share game logic between Unity and other .NET code,
to write tests, or to connect the core to another host.

Read [Multiplayer](multiplayer.md) for how rooms, matches, hosts and shared state work. Everything there applies;
only the names change.

## Names

| JavaScript | C# |
| --- | --- |
| `mp.init()` | `Mp.InitAsync()` |
| `mp.loaded()` | `Mp.Loaded()` |
| `mp.quickPlay({mode, where})` | `Mp.QuickPlayAsync(mode, where)` |
| `mp.createRoom({mode, access, meta})` | `Mp.CreateRoomAsync(new CreateRoom { Mode = …, … })` |
| `mp.joinRoom(code)` | `Mp.JoinRoomAsync(code)` |
| `mp.listRooms({mode, where, limit})` | `Mp.ListRoomsAsync(new ListRooms { … })` |
| `mp.listServers()`, `mp.joinServer(id)` | `Mp.ListServersAsync()`, `Mp.JoinServerAsync(id)` |
| `mp.block(pid)` | `Mp.BlockAsync(pid)` |
| `mp.on("player")`, `mp.on("available")` | `Mp.OnPlayer`, `Mp.OnAvailable` |
| `room.on("ready")`, `"match"`, `"event"`… | `Room.OnReady`, `Room.OnMatch`, `Room.OnEvent`… |
| `room.players`, `room.me`, `room.isHost`, `room.code` | `Room.Players`, `Room.Me`, `Room.IsHost`, `Room.Code` |
| `room.send(type, data, {to, playerId})` | `Room.Send(type, data, SendTo.Others, playerId)` |
| `room.setMine(patch)`, `room.getState(pid)` | `Room.SetMine(patch)`, `Room.GetState(pid)` |
| `room.setShared(key, value, {hostOnly})` | `Room.SetShared(key, value, hostOnly)` |
| `room.setSharedIf(key, value, rev)` | `Room.SetSharedIfAsync(key, value, rev)` |
| `room.start()`, `room.playAgain()` | `Room.StartAsync()`, `Room.PlayAgainAsync()` |
| `room.endMatch({winner, scores})` | `Room.EndMatch(winner, scores)` |
| `room.setReady(ready)` | `Room.SetReadyAsync(ready)` |
| `room.copyInvite()`, `room.shareInvite({text})` | `Room.CopyInviteAsync()`, `Room.ShareInviteAsync(text)` |
| `room.kick(pid, {ban, hours})` | `Room.KickAsync(pid, new Kick { Ban = BanScope.Room, … })` |
| `room.report(pid, {reason})` | `Room.ReportAsync(pid, ReportReason.Cheating)` |
| `room.setMeta(meta)`, `room.setAccess(access)` | `Room.SetMetaAsync(meta)`, `Room.SetAccessAsync(RoomAccess.Public)` |
| `room.leave()` | `Room.Leave()` |
| `NimbleError` | `NimbleException` |

A call never throws: a refusal is a faulted `Task` with a `NimbleException` that has `Code`, `Retryable`,
`RetryAfterMs`, `Reason`, `Field` and `Allowed`. [Errors](errors.md#multiplayer-nimbleerror) lists the codes.

```csharp
using System.Threading.Tasks;
using NimbleFox.Multiplayer;

static async Task Join(string code)
{
    try
    {
        await Mp.JoinRoomAsync(code);
    }
    catch (NimbleException e) when (e.Code == "ROOM_NOT_FOUND")
    {
        // show "No room has that code."
    }
}
```

## Connecting the core

The core keeps no thread and opens no socket. It talks to the page through an `IMpPort`:

```csharp
public interface IMpPort
{
    bool PostText(string json);   // one control message (a JSON object) to the page
    int TryCopy(string text);     // start a clipboard write: 0 when there is no clipboard, else an id
    int CopyState(int id);        // 0 waiting, 1 written, -1 refused
    void PostLoaded();            // the ready signal (nimble-loaded)
    double NowMs { get; }         // the port's clock
}
```

`Mp.Attach(port)` runs the SDK on a port. Pass each message from the page to `Mp.Receive(json)`, and call
`Mp.Tick()` regularly on the same thread: answers, events and timers (init's 3 s, a call's 30 s `TIMEOUT`, the
pacing of `SetMine`) all run inside those two calls. `Mp.Detach()` forgets the port. With no port attached,
`Mp.InitAsync()` answers `Available` false at once.

The Unity package does this for you in WebGL builds. Outside a Nimble Fox page there is nothing to connect to, so
attach a port of your own only for tests and tools.

## Other parts

- `LockstepSession<TInput>` with `ISimulation<TInput>` and `LockstepConfig`: the lockstep and rollback core. It never
  touches the network: you send what it raises to the room and feed back what arrives with `AddRemoteInput` and
  `AddRemoteChecksum`.
- `NFixed`: 32.32 fixed-point arithmetic that agrees on every computer, and with the JavaScript SDK's `NFixed`.
- `NetPredictor` and the movement models `TopDown2D`, `Platformer2D`, `Walker3D` and `ArcadeCar`.
- `NimbleTimeSync`: the room's clock, round trip and render time.

The JavaScript and C# SDKs run the same [protocol vectors](../protocol/vectors/README.md), so they behave alike byte
for byte.
