// Tests: twins.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public class TwinsTests
    {
        static readonly JsonElement Golden = Oracles.Json("golden/twins.json");
        static double Tolerance => Golden.GetProperty("tolerance").GetDouble();

        public static IEnumerable<object[]> Cases =>
            Oracles.Json("golden/twins.json").GetProperty("cases").EnumerateArray().Select(c => new object[] { c.GetProperty("id").GetString() });

        static JsonElement Case(string id) => Golden.GetProperty("cases").EnumerateArray().Single(c => c.GetProperty("id").GetString() == id);

        static float P(JsonElement o, string name) => (float)o.GetProperty(name).GetDouble();

        /// <summary>One twin behind a uniform face: step with the golden input row, read a state field by its golden name.</summary>
        sealed class Twin
        {
            public Action<JsonElement> Step;
            public Func<string, object> Get;
        }

        static Twin Make(JsonElement c)
        {
            var p = c.GetProperty("params");
            var s0 = c.GetProperty("initial");
            float dt = (float)c.GetProperty("dt").GetDouble();
            switch (c.GetProperty("model").GetString())
            {
                case "TopDown2D":
                    {
                        IMovementModel<TopDown2DState, TopDown2DInput> m = new TopDown2D { MaxSpeed = P(p, "maxSpeed"), Accel = P(p, "accel"), Decel = P(p, "decel") };
                        var s = new TopDown2DState { X = P(s0, "x"), Y = P(s0, "y"), Vx = P(s0, "vx"), Vy = P(s0, "vy") };
                        return new Twin
                        {
                            Step = i => s = m.Step(s, new TopDown2DInput { MoveX = (float)i[0].GetDouble(), MoveY = (float)i[1].GetDouble() }, dt),
                            Get = k => k switch { "x" => s.X, "y" => s.Y, "vx" => s.Vx, "vy" => (object)s.Vy, _ => null },
                        };
                    }
                case "Platformer2D":
                    {
                        IMovementModel<Platformer2DState, Platformer2DInput> m = new Platformer2D
                        {
                            MaxSpeed = P(p, "maxSpeed"), Accel = P(p, "accel"), Decel = P(p, "decel"),
                            Gravity = P(p, "gravity"), JumpSpeed = P(p, "jumpSpeed"), MaxFallSpeed = P(p, "maxFallSpeed"),
                        };
                        var s = new Platformer2DState { X = P(s0, "x"), Y = P(s0, "y"), Vx = P(s0, "vx"), Vy = P(s0, "vy"), Grounded = s0.GetProperty("grounded").GetBoolean() };
                        return new Twin
                        {
                            Step = i => s = m.Step(s, new Platformer2DInput { MoveX = (float)i[0].GetDouble(), Jump = i[1].GetBoolean() }, dt),
                            Get = k => k switch { "x" => s.X, "y" => s.Y, "vx" => s.Vx, "vy" => s.Vy, "grounded" => (object)s.Grounded, _ => null },
                        };
                    }
                case "Walker3D":
                    {
                        IMovementModel<Walker3DState, Walker3DInput> m = new Walker3D
                        {
                            MaxSpeed = P(p, "maxSpeed"), Accel = P(p, "accel"), Decel = P(p, "decel"),
                            Gravity = P(p, "gravity"), JumpSpeed = P(p, "jumpSpeed"), MaxFallSpeed = P(p, "maxFallSpeed"),
                        };
                        var s = new Walker3DState
                        {
                            X = P(s0, "x"), Y = P(s0, "y"), Z = P(s0, "z"), Vx = P(s0, "vx"), Vy = P(s0, "vy"), Vz = P(s0, "vz"),
                            Grounded = s0.GetProperty("grounded").GetBoolean(),
                        };
                        return new Twin
                        {
                            Step = i => s = m.Step(s, new Walker3DInput { MoveX = (float)i[0].GetDouble(), MoveZ = (float)i[1].GetDouble(), Jump = i[2].GetBoolean() }, dt),
                            Get = k => k switch
                            {
                                "x" => s.X, "y" => s.Y, "z" => s.Z, "vx" => s.Vx, "vy" => s.Vy, "vz" => s.Vz, "grounded" => (object)s.Grounded, _ => null,
                            },
                        };
                    }
                case "ArcadeCar":
                    {
                        IMovementModel<ArcadeCarState, ArcadeCarInput> m = new ArcadeCar
                        {
                            MaxSpeed = P(p, "maxSpeed"), MaxReverseSpeed = P(p, "maxReverseSpeed"), Accel = P(p, "accel"),
                            Brake = P(p, "brake"), Drag = P(p, "drag"), TurnRate = P(p, "turnRate"),
                        };
                        var s = new ArcadeCarState { X = P(s0, "x"), Z = P(s0, "z"), DirX = P(s0, "dirX"), DirZ = P(s0, "dirZ"), Speed = P(s0, "speed") };
                        return new Twin
                        {
                            Step = i => s = m.Step(s, new ArcadeCarInput { Throttle = (float)i[0].GetDouble(), Steer = (float)i[1].GetDouble() }, dt),
                            Get = k => k switch { "x" => s.X, "z" => s.Z, "dirX" => s.DirX, "dirZ" => s.DirZ, "speed" => (object)s.Speed, _ => null },
                        };
                    }
            }
            throw new InvalidOperationException(c.GetProperty("model").GetString());
        }

        [Fact(DisplayName = "twins' parity (C# side): the golden file covers the four shipped twins, 600 steps each")]
        public void GoldenCoversTheFourTwins()
        {
            Assert.Equal(new[] { "ArcadeCar", "Platformer2D", "TopDown2D", "Walker3D" },
                Golden.GetProperty("models").EnumerateObject().Select(m => m.Name).OrderBy(n => n, StringComparer.Ordinal));
            Assert.Equal(1e-4, Tolerance);
            foreach (var c in Golden.GetProperty("cases").EnumerateArray())
                Assert.Equal(600, c.GetProperty("inputs").GetArrayLength());
        }

        [Theory(DisplayName = "twins' parity (C# side): positions and velocities within 1e-4 of the golden file at every checkpoint over 600 steps")]
        [MemberData(nameof(Cases))]
        public void MatchesGolden(string id)
        {
            var c = Case(id);
            var stateNames = Golden.GetProperty("models").GetProperty(c.GetProperty("model").GetString()).GetProperty("state").EnumerateArray().Select(n => n.GetString()).ToList();
            var twin = Make(c);
            var checkpoints = c.GetProperty("checkpoints").EnumerateArray().ToDictionary(k => k.GetProperty("step").GetInt32(), k => k.GetProperty("state"));
            var off = new List<string>();
            int step = 0;
            foreach (var input in c.GetProperty("inputs").EnumerateArray())
            {
                twin.Step(input);
                step++;
                if (!checkpoints.TryGetValue(step, out var want)) continue;
                foreach (var name in stateNames)
                {
                    object got = twin.Get(name);
                    var w = want.GetProperty(name);
                    if (w.ValueKind == JsonValueKind.True || w.ValueKind == JsonValueKind.False)
                    {
                        if (!(got is bool b) || b != w.GetBoolean()) off.Add("step " + step + " " + name + ": " + got + " != " + w);
                    }
                    else if (!(got is float f) || !(Math.Abs(f - w.GetDouble()) <= Tolerance))
                        off.Add("step " + step + " " + name + ": " + got + " vs " + w.GetDouble());
                }
                if (off.Count > 5) break;
            }
            Assert.True(step == 600 || off.Count > 5, id + ": ran " + step + " steps");
            Assert.True(off.Count == 0, id + ":\n" + string.Join("\n", off));
        }

        // ---- NetPredictor -----------------------------------------------------------------------------

        // A test-only movement model: the oracle is this file's own arithmetic, never the SDK's twins.
        public struct GliderState { public float X, Y; }
        public struct GliderInput { public float Vx, Vy; }

        sealed class Glider : IMovementModel<GliderState, GliderInput>
        {
            public GliderState Step(GliderState s, GliderInput i, float dt) => new GliderState { X = s.X + i.Vx * dt, Y = s.Y + i.Vy * dt };
        }

        static readonly Func<GliderState, NetVec3> Pos = s => new NetVec3(s.X, s.Y, 0f);
        const float Dt = 1f / 60f;

        static GliderInput In(int k) => new GliderInput { Vx = (k % 3) - 1 + 0.5f, Vy = (k % 5) * 0.25f };

        static GliderState Run(GliderState s, int from, int to)
        {
            var g = new Glider();
            for (int k = from; k <= to; k++) s = g.Step(s, In(k), Dt);
            return s;
        }

        static float Dist(NetVec3 a, NetVec3 b) => MathF.Sqrt((a.X - b.X) * (a.X - b.X) + (a.Y - b.Y) * (a.Y - b.Y) + (a.Z - b.Z) * (a.Z - b.Z));

        static NetPredictor<GliderState, GliderInput> PredictTen(out GliderState start)
        {
            start = new GliderState { X = 1f, Y = -2f };
            var p = new NetPredictor<GliderState, GliderInput>(new Glider(), start, Pos);
            for (int k = 1; k <= 10; k++) Assert.Equal((uint)k, p.Predict(In(k), Dt));
            return p;
        }

        [Fact(DisplayName = "NetPredictor: Predict steps the model at once and stamps inputs with seq 1, 2, 3, ...")]
        public void PredictStepsAndStamps()
        {
            var p = PredictTen(out var start);
            Assert.Equal(Run(start, 1, 10), p.Current);
            Assert.Equal(10, p.PendingCount);
            Assert.Equal(0.5f, p.SmoothThreshold);
            Assert.Equal(100.0, p.CorrectionSmoothingMs);
        }

        [Fact(DisplayName = "NetPredictor: Reconcile with an agreeing server state keeps the prediction and drops acknowledged inputs")]
        public void ReconcileAgreeing()
        {
            var p = PredictTen(out var start);
            var before = p.Current;
            p.Reconcile(Run(start, 1, 6), 6);
            Assert.Equal(before, p.Current);
            Assert.Equal(4, p.PendingCount);
            Assert.True(Dist(Pos(p.Current), p.DisplayPosition) < 1e-6f);
        }

        [Fact(DisplayName = "NetPredictor: Reconcile sets the server state at AckSeq and replays the unacknowledged inputs")]
        public void ReconcileReplays()
        {
            var p = PredictTen(out var start);
            var server = Run(start, 1, 6);
            server.X += 0.3f;
            p.Reconcile(server, 6);
            Assert.Equal(Run(server, 7, 10), p.Current);
            Assert.Equal(4, p.PendingCount);
            p.Reconcile(Run(server, 7, 10), 10);
            Assert.Equal(0, p.PendingCount);
            Assert.Equal(Run(server, 7, 10), p.Current);
            Assert.Equal(11u, p.Predict(In(11), Dt));
        }

        [Fact(DisplayName = "NetPredictor: an error under SmoothThreshold (0.5) blends out over CorrectionSmoothingMs (100 ms)")]
        public void SmallErrorsBlend()
        {
            var p = PredictTen(out var start);
            var shown = Pos(p.Current);
            var server = Run(start, 1, 6);
            server.X += 0.3f;
            p.Reconcile(server, 6);
            Assert.True(Dist(shown, p.DisplayPosition) < 1e-5f, "the display doesn't jump at the correction");
            float last = Dist(Pos(p.Current), p.DisplayPosition);
            Assert.InRange(last, 0.29f, 0.31f);
            var still = new GliderInput();
            for (int k = 1; k <= 6; k++) // 6 x 1/60 s = 100 ms
            {
                p.Predict(still, Dt);
                float d = Dist(Pos(p.Current), p.DisplayPosition);
                Assert.True(d <= last + 1e-6f, "the error only shrinks");
                if (k == 3) Assert.InRange(d, 0.01f, 0.29f);
                last = d;
            }
            Assert.True(last < 1e-5f, "blended out after 100 ms, left " + last);
        }

        [Fact(DisplayName = "NetPredictor: an error of SmoothThreshold or more snaps")]
        public void LargeErrorsSnap()
        {
            var p = PredictTen(out var start);
            var server = Run(start, 1, 6);
            server.X += 2f;
            p.Reconcile(server, 6);
            Assert.Equal(Run(server, 7, 10), p.Current);
            Assert.True(Dist(Pos(p.Current), p.DisplayPosition) < 1e-6f);
        }

        [Fact(DisplayName = "NetPredictor: the shipped twins plug in as IMovementModel")]
        public void TwinsPlugIn()
        {
            var model = new TopDown2D { MaxSpeed = 6f, Accel = 40f, Decel = 30f };
            var p = new NetPredictor<TopDown2DState, TopDown2DInput>(model, new TopDown2DState(), s => new NetVec3(s.X, s.Y, 0f));
            var expect = new TopDown2DState();
            for (int k = 0; k < 30; k++)
            {
                var input = new TopDown2DInput { MoveX = 1f, MoveY = k < 15 ? 1f : 0f };
                p.Predict(input, Dt);
                expect = model.Step(expect, input, Dt);
            }
            Assert.Equal(expect, p.Current);
            Assert.True(p.Current.X > 0f);
        }
    }
}
