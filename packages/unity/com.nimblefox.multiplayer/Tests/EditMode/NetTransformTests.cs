// Tests: net transform.

using System;
using System.Collections.Generic;
using NUnit.Framework;
using UnityEngine;

namespace NimbleFox.Multiplayer.Tests
{
    public class NetTransformTests
    {
        Made made;

        [SetUp] public void SetUp() => made = new Made();
        [TearDown] public void TearDown() => made.Dispose();

        NetTransform Entity(NetTransformMode mode = NetTransformMode.Snapshot)
        {
            var t = made.Add<NetTransform>("entity");
            t.Mode = mode;
            return t;
        }

        static float Error(Vector3 a, Vector3 b) => (a - b).magnitude;

        // ---- the jitter test (TESTING) --------------------------------------------------------------------

        static readonly Vector3 Start = new Vector3(-20f, 1f, 10f);
        static readonly Vector3 Velocity = new Vector3(3f, 0f, 4f); // 5 units/s along a diagonal
        const double TickMs = 50;
        static Vector3 TrueAt(double serverMs) => Start + Velocity * (float)(serverMs / 1000.0);

        /// <summary>
        /// Snapshots every 50 ms arrive 40 ms + U(0, 20 ms) later; 60 fps frames render at local time − delayMs, each
        /// after feeding what has arrived. Returns the worst error over frames after the first second, as a fraction
        /// of one snapshot's displacement (5 units/s × 50 ms = 0.25 units), off the line and along it.
        /// </summary>
        (double across, double along, int frames) Run(double delayMs, int seed)
        {
            var entity = Entity();
            var random = new System.Random(seed);
            var arrivals = new List<(double at, double server)>();
            for (double server = 1000; server <= 12_000; server += TickMs) arrivals.Add((server + 40 + random.NextDouble() * 20, server));
            int next = 0, frames = 0;
            double across = 0, along = 0, step = (Velocity * (float)(TickMs / 1000)).magnitude;
            var direction = Velocity.normalized;
            for (double local = 1200; local <= 11_500; local += 1000.0 / 60)
            {
                while (next < arrivals.Count && arrivals[next].at <= local)
                {
                    entity.AddSample(arrivals[next].server, TrueAt(arrivals[next].server), Quaternion.identity);
                    next++;
                }
                double render = local - delayMs;
                entity.Apply(render);
                if (local < 2200) continue;
                var error = entity.transform.position - TrueAt(render);
                double off = (error - direction * Vector3.Dot(error, direction)).magnitude;
                across = Math.Max(across, off / step);
                along = Math.Max(along, Math.Abs(Vector3.Dot(error, direction)) / step);
                frames++;
            }
            return (across, along, frames);
        }

        [Test(Description = "TESTING: with 20 ms jitter and a 120 ms render delay, a constant-velocity entity's drawn path deviates ≤ 2 % from the straight line, across and along it")]
        public void JitterWithinTwoPercent()
        {
            var (across, along, frames) = Run(delayMs: 120, seed: 859);
            Assert.That(frames, Is.GreaterThan(500));
            Assert.That(across, Is.LessThanOrEqualTo(0.02), "off the line");
            Assert.That(along, Is.LessThanOrEqualTo(0.02), "along the line (no stutter)");
        }

        [Test(Description = "TESTING: the same with a 50 ms delay, where the newest sample is often older than the render time (extrapolation within 100 ms)")]
        public void JitterWithinTwoPercentWhileExtrapolating()
        {
            var (across, along, _) = Run(delayMs: 50, seed: 21);
            Assert.That(across, Is.LessThanOrEqualTo(0.02), "off the line");
            Assert.That(along, Is.LessThanOrEqualTo(0.02), "along the line");
        }

        // ---- the modes ----------------------------------------------------------------------------------------------

        [Test(Description = "without velocity, position is linear and rotation is slerped between the two samples around the render time")]
        public void LinearAndSlerp()
        {
            var entity = Entity();
            var turned = Quaternion.AngleAxis(90f, Vector3.up);
            entity.AddSample(1000, Vector3.zero, Quaternion.identity);
            entity.AddSample(1100, new Vector3(10f, 0f, 0f), turned);
            entity.Apply(1025);
            Assert.That(Error(entity.transform.position, new Vector3(2.5f, 0f, 0f)), Is.LessThan(1e-4f));
            Assert.That(Quaternion.Angle(entity.transform.rotation, Quaternion.Slerp(Quaternion.identity, turned, 0.25f)), Is.LessThan(0.1f));
            entity.Apply(1100);
            Assert.That(Error(entity.transform.position, new Vector3(10f, 0f, 0f)), Is.LessThan(1e-4f));
        }

        [Test(Description = "with velocity in the samples it is Hermite: on a circle the midpoint is far closer than the chord's, and without velocity it is the chord's")]
        public void HermiteWithVelocity()
        {
            const float radius = 10f, omega = Mathf.PI / 2; // a quarter turn a second
            Vector3 At(double ms) => new Vector3(radius * Mathf.Cos(omega * (float)(ms / 1000)), 0f, radius * Mathf.Sin(omega * (float)(ms / 1000)));
            Vector3 VelocityAt(double ms) => new Vector3(-radius * omega * Mathf.Sin(omega * (float)(ms / 1000)), 0f, radius * omega * Mathf.Cos(omega * (float)(ms / 1000)));
            var hermite = Entity();
            var linear = Entity();
            for (double ms = 0; ms <= 1000; ms += 100)
            {
                hermite.AddSample(ms, At(ms), Quaternion.identity, VelocityAt(ms));
                linear.AddSample(ms, At(ms), Quaternion.identity);
            }
            hermite.Apply(450);
            linear.Apply(450);
            var chord = (At(400) + At(500)) / 2;
            float chordError = Error(chord, At(450));
            Assert.That(Error(linear.transform.position, chord), Is.LessThan(1e-4f), "linear: the chord's midpoint");
            Assert.That(Error(hermite.transform.position, At(450)), Is.LessThan(0.25f * chordError), "Hermite: on the curve");
        }

        [Test(Description = "past the newest sample it extrapolates for at most ExtrapolateMs (100), then holds")]
        public void ExtrapolatesThenHolds()
        {
            var entity = Entity();
            Assert.That(entity.ExtrapolateMs, Is.EqualTo(100.0), "the default");
            entity.AddSample(1000, Vector3.zero, Quaternion.identity);
            entity.AddSample(1100, new Vector3(1f, 0f, 0f), Quaternion.identity); // 10 units/s
            entity.Apply(1150);
            Assert.That(entity.transform.position.x, Is.EqualTo(1.5f).Within(1e-3f));
            entity.Apply(1200);
            Assert.That(entity.transform.position.x, Is.EqualTo(2.0f).Within(1e-3f));
            entity.Apply(1500);
            Assert.That(entity.transform.position.x, Is.EqualTo(2.0f).Within(1e-3f), "held at +100 ms");
        }

        [Test(Description = "two samples further apart than TeleportDistance snap (never drawn in between) and nothing is extrapolated from the jump")]
        public void SnapsPastTeleportDistance()
        {
            var entity = Entity();
            entity.TeleportDistance = 3f;
            entity.AddSample(1000, Vector3.zero, Quaternion.identity);
            entity.AddSample(1100, new Vector3(1f, 0f, 0f), Quaternion.identity);
            entity.AddSample(1200, new Vector3(50f, 0f, 0f), Quaternion.identity);
            foreach (var t in new[] { 1120.0, 1150.0, 1180.0 })
            {
                entity.Apply(t);
                float x = entity.transform.position.x;
                Assert.That(Mathf.Abs(x - 1f) < 1e-3f || Mathf.Abs(x - 50f) < 1e-3f, Is.True, $"at {t}: {x} is one end or the other");
            }
            entity.Apply(1250);
            Assert.That(entity.transform.position.x, Is.EqualTo(50f).Within(1e-3f));
        }

        [Test(Description = "an entity with a spawn time isn't shown until the render time reaches it")]
        public void NotShownBeforeItsSpawnTime()
        {
            var entity = Entity();
            entity.SpawnTimeMs = 1500;
            entity.AddSample(1400, Vector3.zero, Quaternion.identity);
            entity.AddSample(1600, Vector3.one, Quaternion.identity);
            entity.Apply(1450);
            Assert.That(entity.Shown, Is.False);
            entity.Apply(1500);
            Assert.That(entity.Shown, Is.True);
        }

        [Test(Description = "in owned mode a remote instance buffers states by their receive time and interpolates the same way")]
        public void OwnedRemoteInterpolates()
        {
            var entity = Entity(NetTransformMode.Owned);
            entity.AddSample(5000, new Vector3(0f, 2f, 0f), Quaternion.identity);
            entity.AddSample(5050, new Vector3(0f, 2f, 5f), Quaternion.identity);
            entity.Apply(5010);
            Assert.That(Error(entity.transform.position, new Vector3(0f, 2f, 1f)), Is.LessThan(1e-4f));
        }
    }
}
