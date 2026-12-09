// Tests: nfixed.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Text.Json;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public class NFixedTests
    {
        static readonly string[] Ops = { "fromInt", "fromRatio", "add", "sub", "mul", "div", "sqrt", "sin", "cos" };

        public static IEnumerable<object[]> OpNames => Ops.Select(o => new object[] { o });

        static long Raw(string hex) => unchecked((long)ulong.Parse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture));
        static string Hex(long raw) => unchecked((ulong)raw).ToString("x16", CultureInfo.InvariantCulture);
        static NFixed N(JsonElement v, string name) => NFixed.FromRaw(Raw(v.GetProperty(name).GetString()));

        static NFixed Apply(JsonElement v)
        {
            switch (v.GetProperty("op").GetString())
            {
                case "fromInt": return NFixed.FromInt(v.GetProperty("n").GetInt32());
                case "fromRatio": return NFixed.FromRatio(v.GetProperty("num").GetInt32(), v.GetProperty("den").GetInt32());
                case "add": return N(v, "a") + N(v, "b");
                case "sub": return N(v, "a") - N(v, "b");
                case "mul": return N(v, "a") * N(v, "b");
                case "div": return N(v, "a") / N(v, "b");
                case "sqrt": return NFixed.Sqrt(N(v, "a"));
                case "sin": return NFixed.Sin(N(v, "a"));
                case "cos": return NFixed.Cos(N(v, "a"));
            }
            throw new InvalidOperationException(v.GetProperty("op").GetString());
        }

        [Theory(DisplayName = "NFixed (C# side of shared vectors): every vector of the op matches bit for bit")]
        [MemberData(nameof(OpNames))]
        public void MatchesVectors(string op)
        {
            var vectors = Oracles.Ops("nfixed.jsonl", op).ToList();
            Assert.NotEmpty(vectors);
            var failures = new List<string>();
            foreach (var v in vectors)
            {
                string got;
                try { got = Hex(Apply(v).Raw); }
                catch (Exception e) { got = e.GetType().Name; }
                if (got != v.GetProperty("r").GetString())
                    failures.Add(v.GetProperty("id").GetString() + " " + v.GetRawText() + " got " + got);
            }
            Assert.True(failures.Count == 0, failures.Count + " of " + vectors.Count + " differ:\n" + string.Join("\n", failures.Take(10)));
        }

        [Fact(DisplayName = "NFixed: the vector file holds only the ops above (a new op needs a C# test)")]
        public void VectorOpsAreKnown()
        {
            Assert.Empty(Oracles.Jsonl("nfixed.jsonl").Select(v => v.GetProperty("op").GetString()).Distinct().Except(Ops));
        }

        [Fact(DisplayName = "NFixed: a Q32.32 value type in one long")]
        public void IsAQ32_32Long()
        {
            Assert.True(typeof(NFixed).IsValueType);
            Assert.Equal(8, Unsafe.SizeOf<NFixed>());
            Assert.Equal(1L << 32, NFixed.FromInt(1).Raw);
            Assert.Equal(unchecked((long)0xfffffffd80000000UL), NFixed.FromRatio(-5, 2).Raw);
            Assert.Equal(NFixed.FromRatio(3, 4), NFixed.FromRaw(3L << 30));
            Assert.NotEqual(NFixed.FromRatio(3, 4), NFixed.FromRaw((3L << 30) + 1));
        }

        [Fact(DisplayName = "NFixed: operators leave their operands unchanged and are pure")]
        public void OperatorsArePure()
        {
            var a = NFixed.FromRatio(7, 3);
            var b = NFixed.FromRatio(-5, 4);
            long ra = a.Raw, rb = b.Raw;
            var s1 = a * b + a / b - NFixed.Sin(a) * NFixed.Cos(b) + NFixed.Sqrt(a);
            var s2 = a * b + a / b - NFixed.Sin(a) * NFixed.Cos(b) + NFixed.Sqrt(a);
            Assert.Equal(ra, a.Raw);
            Assert.Equal(rb, b.Raw);
            Assert.Equal(s1.Raw, s2.Raw);
        }
    }
}
