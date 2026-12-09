// Test support: oracles.

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;

namespace NimbleFox.Multiplayer.Tests
{
    internal static class Oracles
    {
        static readonly Lazy<string> protocolDir = new Lazy<string>(FindProtocolDir);

        /// <summary>multiplayer/protocol in this checkout.</summary>
        public static string ProtocolDir => protocolDir.Value;
        public static string VectorsDir => Path.Combine(ProtocolDir, "vectors");
        public static string GoldenDir => Path.Combine(ProtocolDir, "golden");

        static string FindProtocolDir()
        {
            for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
            {
                var candidate = Path.Combine(dir.FullName, "protocol");
                if (File.Exists(Path.Combine(candidate, "vectors", "README.md"))) return candidate;
            }
            throw new InvalidOperationException("protocol/vectors not found above " + AppContext.BaseDirectory);
        }

        static readonly Dictionary<string, List<JsonElement>> cache = new Dictionary<string, List<JsonElement>>();

        public static List<JsonElement> Jsonl(string file)
        {
            lock (cache)
            {
                if (!cache.TryGetValue(file, out var list))
                {
                    list = File.ReadAllLines(Path.Combine(VectorsDir, file))
                        .Where(l => l.Trim().Length > 0)
                        .Select(l => JsonDocument.Parse(l).RootElement.Clone())
                        .ToList();
                    cache[file] = list;
                }
                return list;
            }
        }

        public static JsonElement Json(string pathUnderProtocol) =>
            JsonDocument.Parse(File.ReadAllText(Path.Combine(ProtocolDir, pathUnderProtocol))).RootElement.Clone();

        public static IEnumerable<JsonElement> Ops(string file, params string[] ops) =>
            Jsonl(file).Where(v => ops.Contains(v.GetProperty("op").GetString()));

        public static JsonElement ById(string file, string id) =>
            Jsonl(file).Single(v => v.GetProperty("id").GetString() == id);

        /// <summary>xunit MemberData rows: one vector id per row.</summary>
        public static IEnumerable<object[]> Ids(string file, params string[] ops) =>
            Ops(file, ops).Select(v => new object[] { v.GetProperty("id").GetString() });

        /// <summary>A bytes spec: a hex string, or a list of hex strings and {"zeros": n} runs.</summary>
        public static byte[] Bytes(JsonElement spec)
        {
            if (spec.ValueKind == JsonValueKind.String) return FromHex(spec.GetString());
            var all = new List<byte>();
            foreach (var part in spec.EnumerateArray())
            {
                if (part.ValueKind == JsonValueKind.String) all.AddRange(FromHex(part.GetString()));
                else all.AddRange(new byte[part.GetProperty("zeros").GetInt32()]);
            }
            return all.ToArray();
        }

        /// <summary>A text spec: a list of strings and {"repeat": s, "times": n} runs.</summary>
        public static string Text(JsonElement spec)
        {
            if (spec.ValueKind == JsonValueKind.String) return spec.GetString();
            var sb = new StringBuilder();
            foreach (var part in spec.EnumerateArray())
            {
                if (part.ValueKind == JsonValueKind.String) sb.Append(part.GetString());
                else
                {
                    var s = part.GetProperty("repeat").GetString();
                    for (int i = part.GetProperty("times").GetInt32(); i > 0; i--) sb.Append(s);
                }
            }
            return sb.ToString();
        }

        public static byte[] FromHex(string hex) => Convert.FromHexString(hex);
        public static string Hex(byte[] bytes) => Convert.ToHexString(bytes).ToLowerInvariant();

        public static bool Has(this JsonElement e, string name) =>
            e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out _);
    }
}
