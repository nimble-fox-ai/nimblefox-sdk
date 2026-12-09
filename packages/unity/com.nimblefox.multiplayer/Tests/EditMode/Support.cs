// Tests: support.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using UnityEngine;

namespace NimbleFox.Multiplayer.Tests
{
    internal static class Frames
    {
        /// <summary>An encoded down frame from the server (from = 0xFFFF) unless <paramref name="from"/> says otherwise.</summary>
        public static byte[] Down(int kind, uint seq, int channel, byte[] payload, bool latestWins = false, int from = 0xFFFF)
        {
            var frame = new NetFrame { Kind = kind, Reliable = seq > 0, LatestWins = latestWins, Channel = channel, Seq = seq, From = from, Payload = payload };
            return NetProtocol.EncodeFrame(frame, NetDirection.Down);
        }

        /// <summary>A reliable message frame (kind 2) on channel 2 whose payload is its seq as 4 little-endian bytes and <paramref name="extra"/> zeros.</summary>
        public static byte[] Numbered(uint seq, int extra = 0)
        {
            var payload = new byte[4 + extra];
            BitConverter.GetBytes(seq).CopyTo(payload, 0);
            return Down(2, seq, 2, payload);
        }

        public static uint NumberOf(ReadOnlySpan<byte> payload) => BitConverter.ToUInt32(payload.Slice(0, 4).ToArray(), 0);
    }

    /// <summary>
    /// A transport whose every Poll busy-waits <c>pollUs</c> and then hands out the next numbered frame (an endless
    /// supply). It logs each poll and lets the test log each dispatch, so the order "drain, then dispatch" is visible.
    /// </summary>
    internal sealed class SlowTransport : ITransport
    {
        readonly double pollUs;
        uint next = 1;
        public readonly List<string> Log = new List<string>();
        public int Polls, Handed;

        public SlowTransport(double pollUs) { this.pollUs = pollUs; }

        public int Poll(byte[] buffer, out NetInbound kind)
        {
            var watch = Stopwatch.StartNew();
            while (watch.Elapsed.TotalMilliseconds * 1000 < pollUs) { }
            Polls++;
            Log.Add("poll");
            var frame = Frames.Numbered(next);
            if (buffer.Length < frame.Length)
            {
                kind = NetInbound.None;
                return -frame.Length;
            }
            frame.CopyTo(buffer, 0);
            next++;
            Handed++;
            kind = NetInbound.Frame;
            return frame.Length;
        }

        public bool Send(byte[] buffer, int offset, int count) => true;
        public bool SendText(byte[] utf8, int offset, int count) => true;
        public double NowMs => 0;
        public bool Visible => true;
        public void Shutdown() { }
    }

    internal sealed class Made : IDisposable
    {
        readonly List<UnityEngine.Object> objects = new List<UnityEngine.Object>();

        public T Add<T>(string name) where T : Component
        {
            var go = new GameObject(name);
            objects.Add(go);
            return go.AddComponent<T>();
        }

        public void Dispose()
        {
            foreach (var o in objects) if (o != null) UnityEngine.Object.DestroyImmediate(o);
            objects.Clear();
        }
    }
}
