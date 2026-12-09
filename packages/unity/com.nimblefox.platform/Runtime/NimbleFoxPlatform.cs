using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Threading.Tasks;

namespace NimbleFox.Platform
{
    /// <summary>
    /// A refused or unanswered call. <see cref="Code"/> is the SDK's: UNAVAILABLE (not a WebGL build on a Nimble Fox
    /// page), NO_ANSWER, RATE_LIMITED, BAD_REQUEST, NETWORK, SERVER_ERROR, CONFLICT, … Retry only when
    /// <see cref="Retryable"/>, after <see cref="RetryAfterMs"/> when it is above 0.
    /// </summary>
    public sealed class NimbleFoxException : Exception
    {
        public string Code { get; }
        public bool Retryable { get; }
        public int RetryAfterMs { get; }

        public NimbleFoxException(string code, string message, bool retryable = false, int retryAfterMs = 0)
            : base(string.IsNullOrEmpty(message) ? "Nimble Fox: " + code : message)
        {
            Code = code;
            Retryable = retryable;
            RetryAfterMs = retryAfterMs;
        }
    }

    /// <summary>
    /// The general call into the Nimble Fox JS SDK, which the package's typed classes (<see cref="NimbleFoxPlayer"/>,
    /// <see cref="NimbleFoxLeaderboards"/>, …) use. A game calls these only for what they don't cover.
    /// </summary>
    public static class NimbleFoxPlatform
    {
        /// <summary>What the Unity glue (or a test) hands the bridge to.</summary>
        internal interface IHost
        {
            void Request(int id, string target, string method, string argsJson);
            void Listen(int sub, string target, string evt);
            void Unlisten(int sub);
        }

        /// <summary>Set by the Unity glue: starts the receiver and connects, or answers null where there's no bridge.</summary>
        internal static Func<IHost> Start;

        static IHost host;
        static bool started;
        static int nextId = 1;
        static readonly Dictionary<int, TaskCompletionSource<string>> pending = new Dictionary<int, TaskCompletionSource<string>>();
        static readonly Dictionary<int, Action<string>> listeners = new Dictionary<int, Action<string>>();

        /// <summary>True in a WebGL build with the bridge loaded. A page other than Nimble Fox's still answers UNAVAILABLE.</summary>
        public static bool Available
        {
            get
            {
                Ensure();
                return host != null;
            }
        }

        /// <summary>
        /// Calls <paramref name="method"/> of a part of the SDK (<c>"player"</c>, <c>"saves"</c>, <c>"data"</c>,
        /// <c>"achievements"</c>, <c>"leaderboards"</c>) with a JSON array of arguments, and answers the value as JSON
        /// text. When the method names a field, the answer is its value.
        /// </summary>
        public static Task<string> RequestAsync(string target, string method, string argsJson = "[]")
        {
            Ensure();
            if (host == null)
                return Task.FromException<string>(new NimbleFoxException("UNAVAILABLE", "Nimble Fox's services run in a WebGL build on a Nimble Fox page."));
            var id = nextId++;
            var answer = new TaskCompletionSource<string>();
            pending[id] = answer;
            host.Request(id, target, method, argsJson ?? "[]");
            return answer.Task;
        }

        /// <summary>
        /// Hears an event: <paramref name="onArgs"/> gets its arguments as a JSON array. An event with a method of its
        /// own is named by it, such as <c>("data", "onRefused")</c>. Returns an id for <see cref="Unlisten"/>.
        /// </summary>
        public static int Listen(string target, string evt, Action<string> onArgs)
        {
            Ensure();
            var sub = nextId++;
            listeners[sub] = onArgs;
            host?.Listen(sub, target, evt);
            return sub;
        }

        public static void Unlisten(int sub)
        {
            listeners.Remove(sub);
            host?.Unlisten(sub);
        }

        static void Ensure()
        {
            if (started)
                return;
            started = true;
            host = Start?.Invoke();
        }

        /// <summary>A line from the .jslib: see NimbleFoxPlatform.jslib for its fields.</summary>
        internal static void Receive(string line)
        {
            if (string.IsNullOrEmpty(line))
                return;
            var f = line.Split('\t');
            if (f[0] == "A" && f.Length >= 8 && int.TryParse(f[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out var id))
            {
                if (!pending.TryGetValue(id, out var answer))
                    return;
                pending.Remove(id);
                // The value is last and JSON has no raw tabs, so a split never cuts it; join anyway, to be safe.
                var value = string.Join("\t", f, 7, f.Length - 7);
                if (f[2] == "1")
                    answer.TrySetResult(value);
                else
                {
                    int.TryParse(f[5], NumberStyles.Integer, CultureInfo.InvariantCulture, out var after);
                    answer.TrySetException(new NimbleFoxException(f[3], f[6], f[4] == "1", after));
                }
            }
            else if ((f[0] == "E" || f[0] == "X") && f.Length >= 3 && int.TryParse(f[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out var sub))
            {
                if (f[0] == "X")
                {
                    listeners.Remove(sub);
                    return;
                }
                if (listeners.TryGetValue(sub, out var listener))
                    listener(string.Join("\t", f, 2, f.Length - 2));
            }
        }

        /// <summary>Forgets everything: each Play mode starts afresh, and tests start clean.</summary>
        internal static void Reset(IHost withHost = null)
        {
            foreach (var answer in pending.Values)
                answer.TrySetException(new NimbleFoxException("UNAVAILABLE", "Play mode ended."));
            pending.Clear();
            listeners.Clear();
            nextId = 1;
            host = withHost;
            started = withHost != null;
        }
    }

    /// <summary>JSON text for arguments, without a JSON library.</summary>
    internal static class JsonText
    {
        public static string Str(string s)
        {
            if (s == null)
                return "null";
            var b = new StringBuilder(s.Length + 2).Append('"');
            foreach (var c in s)
            {
                switch (c)
                {
                    case '"': b.Append("\\\""); break;
                    case '\\': b.Append("\\\\"); break;
                    case '\n': b.Append("\\n"); break;
                    case '\r': b.Append("\\r"); break;
                    case '\t': b.Append("\\t"); break;
                    default:
                        if (c < 0x20) b.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        else b.Append(c);
                        break;
                }
            }
            return b.Append('"').ToString();
        }

        public static string Num(double n)
        {
            if (double.IsNaN(n) || double.IsInfinity(n))
                throw new ArgumentException("A number for Nimble Fox is finite.");
            return n.ToString("R", CultureInfo.InvariantCulture);
        }

        /// <summary>A JSON value the game gives as text, or null for none.</summary>
        public static string Raw(string json) => string.IsNullOrEmpty(json) ? "null" : json;
    }
}
