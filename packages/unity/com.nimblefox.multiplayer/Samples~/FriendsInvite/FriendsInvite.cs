// Friends' invite: example game 1 with the C# SDK 2.0. The game draws everything itself:
// a menu (create a room, or join one by its code), the room (its code and invite link, Copy and Share, the players with
// Ready, the host's Start, Remove and Report), the match (first to 3 taps) and Match over with Play again. A friend's
// invite link opens the game with `launch.room`, and the game joins it at once.
// Drop it on a GameObject in an empty scene and build for WebGL; in the Editor, online play isn't available.
using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using UnityEngine;

namespace NimbleFox.Multiplayer.Samples
{
    public sealed class FriendsInvite : MonoBehaviour
    {
        const string Mode = "duel";
        const int Goal = 3;

        string note = "Starting…";
        string typedCode = "";
        bool busy, ready, playing;
        readonly Dictionary<string, int> taps = new Dictionary<string, int>();
        IReadOnlyList<Standing> standings;

        async void Start()
        {
            MpSession session = await Mp.InitAsync();
            if (!session.Available)
            {
                note = "Online play isn't available here.";
                return;
            }
            note = "";
            // A reload's held seat first, then a friend's link; the game decides, and here it joins at once.
            string code = session.Launch?.Resume?.Room ?? session.Launch?.Room;
            if (code != null) await Seat(() => Mp.JoinRoomAsync(code));
        }

        void OnEnable()
        {
            Room.OnReady += OnReady;
            Room.OnMatch += OnMatch;
            Room.OnEvent += OnRoomEvent;
            Room.OnClosed += OnClosed;
        }

        void OnDisable()
        {
            Room.OnReady -= OnReady;
            Room.OnMatch -= OnMatch;
            Room.OnEvent -= OnRoomEvent;
            Room.OnClosed -= OnClosed;
        }

        void OnReady(RoomInfo info)
        {
            ready = false;
            playing = false;
            standings = null;
            note = "Send the link to a friend.";
        }

        void OnMatch(MatchEvent match)
        {
            playing = match.Phase == "started";
            if (playing)
            {
                taps.Clear();
                standings = null;
            }
            else standings = match.Standings;
        }

        void OnRoomEvent(RoomEvent e)
        {
            if (e.Type == "tap") Count(e.From);
        }

        void OnClosed(string reason)
        {
            playing = false;
            note = reason == "kicked" ? "You were removed from the room." : reason == "switched" ? note : "The room closed.";
        }

        void Count(string pid)
        {
            taps.TryGetValue(pid, out int n);
            taps[pid] = ++n;
            if (n >= Goal && Room.IsHost) Room.EndMatch(pid);
        }

        /// <summary>Runs one call, showing its refusal (a NimbleException) instead of throwing.</summary>
        async Task Seat(Func<Task> call)
        {
            if (busy) return;
            busy = true;
            try
            {
                await call();
            }
            catch (NimbleException e)
            {
                note = e.Code == "ROOM_NOT_FOUND" ? "No room with that code." : e.Code == "ROOM_FULL" ? "That room is full." : e.Message;
            }
            finally
            {
                busy = false;
            }
        }

        void OnGUI()
        {
            GUILayout.BeginArea(new Rect(16, 16, Mathf.Min(Screen.width - 32, 480), Screen.height - 32));
            if (Room.Code == null) Menu();
            else if (playing) Match();
            else Lobby();
            if (note.Length > 0) GUILayout.Label(note);
            GUILayout.EndArea();
        }

        void Menu()
        {
            GUILayout.Label("Tap Duel");
            if (GUILayout.Button("Create a room")) _ = Seat(() => Mp.CreateRoomAsync(new CreateRoom { Mode = Mode }));
            GUILayout.BeginHorizontal();
            typedCode = GUILayout.TextField(typedCode, 6);
            if (GUILayout.Button("Join")) _ = Seat(() => Mp.JoinRoomAsync(typedCode));
            GUILayout.EndHorizontal();
        }

        void Lobby()
        {
            GUILayout.Label("Room " + Room.Code);
            GUILayout.Label(Room.InviteUrl);
            GUILayout.BeginHorizontal();
            // Copy from the click itself: the page can copy only during the player's gesture.
            if (GUILayout.Button("Copy link")) _ = Copy();
            if (GUILayout.Button("Share")) _ = Seat(() => Room.ShareInviteAsync("Join my Tap Duel!"));
            GUILayout.EndHorizontal();
            foreach (RoomPlayer p in Room.Players)
            {
                GUILayout.BeginHorizontal();
                GUILayout.Label(p.Name + (p.IsHost ? " (host)" : "") + (p.IsMe ? " (you)" : ""));
                if (Room.IsHost && !p.IsMe)
                {
                    if (GUILayout.Button("Remove")) _ = Seat(() => Room.KickAsync(p.Id, new Kick { Ban = BanScope.Room }));
                    if (GUILayout.Button("Report")) _ = Seat(() => Room.ReportAsync(p.Id, ReportReason.Cheating));
                }
                GUILayout.EndHorizontal();
            }
            if (standings != null) GUILayout.Label(standings.Count > 0 && standings[0].Pid == Room.Me?.Id ? "You won!" : "Match over");
            if (GUILayout.Button(ready ? "Not ready" : "Ready")) _ = SetReady(!ready);
            if (Room.IsHost && GUILayout.Button(standings != null ? "Play again" : "Start"))
                _ = Seat(() => standings != null ? Room.PlayAgainAsync() : Room.StartAsync());
            if (GUILayout.Button("Leave")) Room.Leave();
        }

        void Match()
        {
            foreach (RoomPlayer p in Room.Players)
            {
                taps.TryGetValue(p.Id, out int n);
                GUILayout.Label(p.Name + ": " + n + " / " + Goal);
            }
            if (GUILayout.Button("Tap!", GUILayout.Height(120)))
            {
                Room.Send("tap", null);
                Count(Room.Me.Id);
            }
        }

        async Task Copy()
        {
            CopyResult r = await Room.CopyInviteAsync();
            note = r.Copied ? "Link copied." : "Copy this link: " + r.Url;
        }

        async Task SetReady(bool value)
        {
            await Seat(() => Room.SetReadyAsync(value));
            ready = value;
        }
    }
}
