using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// SDK 2.0's request arguments as the page's host shell checks them (the protocol's parseMpRequest
    ///): exactly the op's keys, each of its shape. An argument that can't be right is refused in the game
    /// (BAD_REQUEST) without asking. What a value may hold beyond its shape (meta's caps and screening, who may kick)
    /// is the server's check.
    /// </summary>
    internal static class MpArgs
    {
        // .NET's $ also matches before a final newline: \z is the end.
        static readonly Regex Id = new Regex(@"^[A-Za-z0-9_:-]{1,64}\z", RegexOptions.CultureInvariant);
        static readonly Regex Pid = new Regex(@"^[A-Z2-7]{1,22}\z", RegexOptions.CultureInvariant);
        static readonly Regex Code = new Regex(@"^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4,6}\z", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
        static readonly Regex ServerId = new Regex(@"^[a-z0-9-]{1,32}\z", RegexOptions.CultureInvariant);
        internal static readonly Regex Event = new Regex(@"^[A-Za-z0-9_:-]{1,32}\z", RegexOptions.CultureInvariant);

        internal static readonly string[] ProtoKeys = { "__proto__", "constructor", "prototype" };
        static readonly string[] Access = { "private", "public" };
        static readonly string[] Bans = { "room", "server", "game" };
        internal static readonly string[] Reasons = { "harassment", "hateful", "sexual", "violent", "cheating", "inappropriate-name", "underage", "spam", "other" };
        const int MaxPlayers = 10000, MaxList = 50, MaxBanHours = 24 * 365, MaxShareText = 200;

        static readonly Regex CodeNoise = new Regex(@"[\s-]+", RegexOptions.CultureInvariant);

        /// <summary>A typed room code as joinRoom asks for it: spaces and dashes dropped, upper case.</summary>
        internal static string NormalizeCode(string code) => CodeNoise.Replace(code, "").ToUpperInvariant();

        public static bool IsId(object v) => v is string s && Id.IsMatch(s);

        public static bool IsPid(object v) => v is string s && Pid.IsMatch(s);

        /// <summary>Whether <paramref name="args"/> (null values left out) are <paramref name="op"/>'s; joinRoom's code goes upper case.</summary>
        public static bool Check(string op, IDictionary<string, object> args)
        {
            bool ok;
            switch (op)
            {
                case "init":
                case "listServers":
                case "copyInvite":
                case "start":
                case "playAgain":
                    ok = Only(args);
                    break;
                case "createRoom":
                    ok = Only(args, "mode", "access", "maxPlayers", "meta") && IsId(Get(args, "mode")) && Opt(args, "access", v => OneOf(v, Access))
                        && Opt(args, "maxPlayers", v => Int(v, 1, MaxPlayers)) && Opt(args, "meta", FlatMeta);
                    break;
                case "joinRoom":
                case "watchRoom":
                    // A typed code as the JS SDK and the shell take it: spaces and dashes dropped, upper case (mp.jsonl MP-0155..0157).
                    ok = Only(args, "code") && Get(args, "code") is string code && Code.IsMatch(NormalizeCode(code));
                    if (ok) args["code"] = NormalizeCode((string)args["code"]);
                    break;
                case "listRooms":
                    ok = Only(args, "mode", "where", "limit") && Opt(args, "mode", IsId) && Opt(args, "where", FlatMeta) && Opt(args, "limit", v => Int(v, 1, MaxList));
                    break;
                case "quickPlay":
                    ok = Only(args, "mode", "where") && IsId(Get(args, "mode")) && Opt(args, "where", FlatMeta);
                    break;
                case "joinServer":
                    ok = Only(args, "id") && Get(args, "id") is string id && ServerId.IsMatch(id);
                    break;
                case "setMeta":
                    ok = Only(args, "meta") && FlatMeta(Get(args, "meta"));
                    break;
                case "setAccess":
                    ok = Only(args, "access") && OneOf(Get(args, "access"), Access);
                    break;
                case "shareInvite":
                    ok = Only(args, "text") && Opt(args, "text", v => v is string s && CharLength(s) <= MaxShareText);
                    break;
                case "setReady":
                    ok = Only(args, "ready") && Get(args, "ready") is bool;
                    break;
                case "kick":
                    ok = Only(args, "pid", "ban", "hours") && IsPid(Get(args, "pid")) && Opt(args, "ban", v => OneOf(v, Bans)) && Opt(args, "hours", v => Int(v, 1, MaxBanHours))
                        && !(args.ContainsKey("hours") && !args.ContainsKey("ban"));
                    break;
                case "report":
                    ok = Only(args, "pid", "reason") && IsPid(Get(args, "pid")) && OneOf(Get(args, "reason"), Reasons);
                    break;
                case "block":
                case "unblock":
                    ok = Only(args, "pid") && IsPid(Get(args, "pid"));
                    break;
                case "count":
                    ok = Only(args, "mode") && Opt(args, "mode", IsId);
                    break;
                case "serverDecide":
                    ok = Only(args, "decision", "shared") && OneOf(Get(args, "decision"), "keep", "reset") && Opt(args, "shared", SafeKeys)
                        && !(args.ContainsKey("shared") && (string)args["decision"] != "keep");
                    break;
                default:
                    return false;
            }
            if (!ok) return false;
            try
            {
                NetJson.Stringify(args); // a value with no JSON form can't be sent
                return true;
            }
            catch (ArgumentException)
            {
                return false;
            }
        }

        /// <summary>The arguments of a call, without its null ones (a key left out is absent, as in JS).</summary>
        public static Dictionary<string, object> Of(params object[] pairs)
        {
            var args = new Dictionary<string, object>();
            for (int i = 0; i + 1 < pairs.Length; i += 2)
                if (pairs[i + 1] != null) args[(string)pairs[i]] = pairs[i + 1];
            return args;
        }

        static object Get(IDictionary<string, object> args, string key) => args.TryGetValue(key, out var v) ? v : null;

        static bool Only(IDictionary<string, object> args, params string[] keys)
        {
            foreach (var k in args.Keys)
                if (Array.IndexOf(keys, k) < 0) return false;
            return true;
        }

        static bool Opt(IDictionary<string, object> args, string key, Func<object, bool> check) => !args.TryGetValue(key, out var v) || check(v);

        static bool OneOf(object v, params string[] values) => v is string s && Array.IndexOf(values, s) >= 0;

        static bool Int(object v, long min, long max) => IsNumber(v, out var d) && d == Math.Floor(d) && d >= min && d <= max;

        internal static bool IsNumber(object v, out double d)
        {
            switch (v)
            {
                case double x: d = x; break;
                case float x: d = x; break;
                case int x: d = x; break;
                case long x: d = x; break;
                case short x: d = x; break;
                case byte x: d = x; break;
                case uint x: d = x; break;
                case ulong x: d = x; break;
                case ushort x: d = x; break;
                case sbyte x: d = x; break;
                case decimal x: d = (double)x; break;
                default: d = 0; return false;
            }
            return !double.IsNaN(d) && !double.IsInfinity(d);
        }

        internal static bool SafeKeys(object v)
        {
            if (!(v is IDictionary<string, object> map)) return false;
            foreach (var k in map.Keys)
                if (Array.IndexOf(ProtoKeys, k) >= 0) return false;
            return true;
        }

        /// <summary>Meta and <c>where</c>: no prototype key, values strings, finite numbers or booleans.</summary>
        static bool FlatMeta(object v)
        {
            if (!SafeKeys(v)) return false;
            foreach (var x in ((IDictionary<string, object>)v).Values)
                if (!(x is string || x is bool || IsNumber(x, out _))) return false;
            return true;
        }

        static int CharLength(string s)
        {
            int n = 0;
            for (int i = 0; i < s.Length; i++, n++)
                if (char.IsHighSurrogate(s[i]) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1])) i++;
            return n;
        }

        /// <summary>An enum's name as the wire has it: InappropriateName → "inappropriate-name".</summary>
        public static string Kebab(Enum e)
        {
            var name = e.ToString();
            var sb = new System.Text.StringBuilder();
            for (int i = 0; i < name.Length; i++)
            {
                if (char.IsUpper(name[i]) && i > 0) sb.Append('-');
                sb.Append(char.ToLowerInvariant(name[i]));
            }
            return sb.ToString();
        }
    }
}
