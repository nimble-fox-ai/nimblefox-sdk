using System;
using System.Threading.Tasks;
using UnityEngine;

namespace NimbleFox.Platform
{
    /// <summary>Who is playing, as Nimble Fox's page says. <c>id</c> is null for a guest.</summary>
    [Serializable]
    public class PlayerInfo
    {
        public string id;
        public string name;
        public bool guest;
        public bool canSignIn;
    }

    /// <summary>The answer to a sign-in that didn't happen here: a signed-in player's game reloads instead.</summary>
    [Serializable]
    public class SignInResult
    {
        public bool signedIn;
        public string reason;
    }

    /// <summary>The player, and Nimble Fox's sign-in for a guest.</summary>
    public static class NimbleFoxPlayer
    {
        public static async Task<PlayerInfo> GetAsync() =>
            JsonUtility.FromJson<PlayerInfo>(await NimbleFoxPlatform.RequestAsync("player", "get"));

        /// <summary>Opens Nimble Fox's sign-in. On a Nimble Fox page the game reloads once the player has signed in.</summary>
        public static async Task<SignInResult> SignInAsync() =>
            JsonUtility.FromJson<SignInResult>(await NimbleFoxPlatform.RequestAsync("player", "signIn"));
    }

    /// <summary>
    /// One save per game and player, as JSON text (at most 512 KiB), kept by Nimble Fox's page: on the player's
    /// account for a member, on the device for a guest. Load once, then save as often as the game likes: saves go out
    /// about once a second at most. Outside a Nimble Fox page saves stay in memory, so play mode works.
    /// </summary>
    public static class NimbleFoxSaves
    {
        static string memory;

        /// <summary>The save as JSON text, or null when there is none yet.</summary>
        public static async Task<string> LoadAsync()
        {
            if (!NimbleFoxPlatform.Available)
                return memory;
            var json = await NimbleFoxPlatform.RequestAsync("saves", "load");
            return json == "null" ? null : json;
        }

        /// <summary>
        /// Saves JSON text. <paramref name="progress"/>, higher is further, lets Nimble Fox keep the furthest save when
        /// two devices meet. False when the save was ignored, before <see cref="LoadAsync"/> has settled.
        /// </summary>
        public static async Task<bool> SaveAsync(string json, double? progress = null)
        {
            if (!NimbleFoxPlatform.Available)
            {
                memory = json;
                return true;
            }
            var args = "[" + JsonText.Raw(json) + (progress.HasValue ? ",{\"progress\":" + JsonText.Num(progress.Value) + "}" : "") + "]";
            return await NimbleFoxPlatform.RequestAsync("saves", "save", args) == "true";
        }

        /// <summary>synced, local, waiting or blocked: where the save is now.</summary>
        public static async Task<string> StatusAsync() =>
            NimbleFoxPlatform.Available ? JsonUtility.FromJson<Text>("{\"value\":" + await NimbleFoxPlatform.RequestAsync("saves", "status") + "}").value : "local";

        internal static void Reset() => memory = null;

#pragma warning disable 0649 // set by JsonUtility
        [Serializable]
        class Text
        {
            public string value;
        }
#pragma warning restore 0649
    }

    /// <summary>A write's answer: its revision, or pending (held until the player's first tap), or local.</summary>
    [Serializable]
    public class DataWrite
    {
        public string revision;
        public bool pending;
        public bool local;
    }

    /// <summary>Per-game data for a member: JSON values (at most 16 KiB each) under keys of a-z, 0-9, _, . and -.</summary>
    public static class NimbleFoxData
    {
        /// <summary>The value under a key as JSON text, or null.</summary>
        public static async Task<string> GetAsync(string key)
        {
            var json = await NimbleFoxPlatform.RequestAsync("data", "get", "[" + JsonText.Str(key) + "]");
            return json == "null" ? null : json;
        }

        /// <summary>Keeps JSON text under a key. With <paramref name="ifRevision"/>, only over that revision, else CONFLICT.</summary>
        public static async Task<DataWrite> SetAsync(string key, string json, string ifRevision = null)
        {
            var options = ifRevision != null ? ",{\"ifRevision\":" + JsonText.Str(ifRevision) + "}" : "";
            return JsonUtility.FromJson<DataWrite>(await NimbleFoxPlatform.RequestAsync("data", "set", "[" + JsonText.Str(key) + "," + JsonText.Raw(json) + options + "]"));
        }

        /// <summary>Every value and its revision, as JSON text: {"values":{…},"revisions":{…}}.</summary>
        public static Task<string> AllAsync() => NimbleFoxPlatform.RequestAsync("data", "all");
    }

    /// <summary>An achievement as nimblefox.json declares it, with this player's value.</summary>
    [Serializable]
    public class Achievement
    {
        public string id;
        public string title;
        public string description;
        public bool hidden;
        public double goal;
        public double value;
        public bool unlocked;
    }

    /// <summary>An achievement's state after a call: <c>isNew</c> is true only on the call that unlocked it.</summary>
    [Serializable]
    public class AchievementResult
    {
        public double value;
        public bool unlocked;
        public bool isNew;
    }

    /// <summary>Achievements declared in the build's StreamingAssets/nimblefox.json.</summary>
    public static class NimbleFoxAchievements
    {
        public static async Task<AchievementResult> UnlockAsync(string id) =>
            Result(await NimbleFoxPlatform.RequestAsync("achievements", "unlock", "[" + JsonText.Str(id) + "]"));

        /// <summary>Records progress: the highest value counts, and it unlocks at its goal.</summary>
        public static async Task<AchievementResult> ProgressAsync(string id, double value) =>
            Result(await NimbleFoxPlatform.RequestAsync("achievements", "progress", "[" + JsonText.Str(id) + "," + JsonText.Num(value) + "]"));

        public static async Task<Achievement[]> ListAsync() =>
            JsonUtility.FromJson<Items<Achievement>>("{\"items\":" + await NimbleFoxPlatform.RequestAsync("achievements", "list") + "}").items;

        // "new" can't be a C# field, so it's read under the name isNew.
        static AchievementResult Result(string json) => JsonUtility.FromJson<AchievementResult>(json.Replace("\"new\":", "\"isNew\":"));
    }

    /// <summary>One row of a board. <c>pid</c> is the player's ID in this game; <c>you</c> marks this player.</summary>
    [Serializable]
    public class LeaderboardEntry
    {
        public int rank;
        public string pid;
        public string name;
        public double score;
        public bool you;
    }

    /// <summary>A board's rows, and this player's own row in <see cref="Me"/>, or null when they have no score.</summary>
    [Serializable]
    public class Leaderboard
    {
        public LeaderboardEntry[] entries;
        public LeaderboardEntry me;

        public LeaderboardEntry Me => me != null && !string.IsNullOrEmpty(me.pid) ? me : null;
    }

    /// <summary>The answer to a score: the player's rank, their best score, and whether this score is the new best.</summary>
    [Serializable]
    public class SubmitResult
    {
        public int rank;
        public double best;
        public bool isBest;
    }

    /// <summary>Hosted leaderboards, declared in the build's StreamingAssets/nimblefox.json (<c>social.leaderboards</c>).</summary>
    public static class NimbleFoxLeaderboards
    {
        /// <summary>
        /// Sends a score. <paramref name="metaJson"/>, a JSON object of at most 1,024 bytes, is kept with the player's
        /// best score and shown to others. One score per board every 10 seconds: more is refused with RATE_LIMITED.
        /// </summary>
        public static async Task<SubmitResult> SubmitAsync(string board, double score, string metaJson = null)
        {
            var options = metaJson != null ? ",{\"meta\":" + metaJson + "}" : "";
            return JsonUtility.FromJson<SubmitResult>(await NimbleFoxPlatform.RequestAsync("leaderboards", "submit", "[" + JsonText.Str(board) + "," + JsonText.Num(score) + options + "]"));
        }

        /// <summary>Reads a board: <paramref name="scope"/> is global, around, friends, week or today; count 1 to 100.</summary>
        public static async Task<Leaderboard> GetAsync(string board, string scope = "global", int count = 10) =>
            JsonUtility.FromJson<Leaderboard>(await NimbleFoxPlatform.RequestAsync("leaderboards", "get",
                "[" + JsonText.Str(board) + ",{\"scope\":" + JsonText.Str(scope) + ",\"count\":" + JsonText.Num(count) + "}]"));
    }

    /// <summary>The ready signal. Nimble Fox's Unity player sends it once the game draws; this is for a game that wants to send it itself.</summary>
    public static class NimbleFoxGame
    {
        public static void Loaded()
        {
            if (NimbleFoxPlatform.Available)
                _ = NimbleFoxPlatform.RequestAsync("", "loaded");
        }
    }

#pragma warning disable 0649 // set by JsonUtility
    [Serializable]
    class Items<T>
    {
        public T[] items;
    }
#pragma warning restore 0649
}
