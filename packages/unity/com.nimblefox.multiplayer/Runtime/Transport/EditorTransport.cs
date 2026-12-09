using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
#if !UNITY_WEBGL || UNITY_EDITOR
using System.Net.WebSockets;
using System.Threading.Tasks;
#endif

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// The Editor and standalone transport: a <c>ClientWebSocket</c> to a local room (<c>nf-room serve</c>)
    /// with the same frames, its batches split into single frames. A background receive loop fills a queue under a
    /// lock and the pump drains it on the main thread: the only use of threads, and never in WebGL. When the socket
    /// closes, the room is over for this player: it hands out <c>nf:room:left</c> with reason "error".
    /// </summary>
    public sealed class EditorTransport : ITransport
    {
        readonly object gate = new object();
        readonly NetInboundQueue inbound = new NetInboundQueue();
        readonly long started = Stopwatch.GetTimestamp();
        readonly CancellationTokenSource stop = new CancellationTokenSource();
#if !UNITY_WEBGL || UNITY_EDITOR
        readonly ClientWebSocket socket = new ClientWebSocket();
        readonly Queue<(byte[] bytes, bool text)> outbox = new Queue<(byte[], bool)>();
        bool sending;
#endif

        /// <summary>Connects to <paramref name="url"/> offering <paramref name="protocols"/> (<c>nf-mp-v1</c> and the ticket).</summary>
        public EditorTransport(Uri url, IEnumerable<string> protocols)
        {
#if !UNITY_WEBGL || UNITY_EDITOR
            foreach (var p in protocols) socket.Options.AddSubProtocol(p);
            _ = Run(url);
#else
            throw new PlatformNotSupportedException("EditorTransport isn't for WebGL; use BridgeTransport");
#endif
        }

        public double NowMs => (Stopwatch.GetTimestamp() - started) * 1000.0 / Stopwatch.Frequency;
        public bool Visible => true;

        public int Poll(byte[] buffer, out NetInbound kind)
        {
            lock (gate) return inbound.Poll(buffer, double.PositiveInfinity, out kind);
        }

        public bool Send(byte[] buffer, int offset, int count)
        {
            // One frame per batch record: [u32 length][frame].
            var record = new byte[4 + count];
            record[0] = (byte)count;
            record[1] = (byte)(count >> 8);
            record[2] = (byte)(count >> 16);
            record[3] = (byte)(count >> 24);
            Buffer.BlockCopy(buffer, offset, record, 4, count);
            return Enqueue(record, false);
        }

        public bool SendText(byte[] utf8, int offset, int count)
        {
            var copy = new byte[count];
            Buffer.BlockCopy(utf8, offset, copy, 0, count);
            return Enqueue(copy, true);
        }

        public void Shutdown()
        {
            stop.Cancel();
#if !UNITY_WEBGL || UNITY_EDITOR
            try
            {
                _ = socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None);
            }
            catch (Exception)
            {
                // already closed
            }
#endif
        }

        void Push(NetInbound kind, byte[] data)
        {
            lock (gate) inbound.Add(kind, data, 0, false);
        }

        void Closed() => Push(NetInbound.Text, System.Text.Encoding.UTF8.GetBytes("{\"type\":\"nf:room:left\",\"protocol\":1,\"reason\":\"error\"}"));

#if !UNITY_WEBGL || UNITY_EDITOR
        bool Enqueue(byte[] bytes, bool text)
        {
            if (socket.State != WebSocketState.Open) return false;
            lock (gate)
            {
                outbox.Enqueue((bytes, text));
                if (sending) return true;
                sending = true;
            }
            _ = Drain();
            return true;
        }

        async Task Drain()
        {
            while (true)
            {
                (byte[] bytes, bool text) next;
                lock (gate)
                {
                    if (outbox.Count == 0)
                    {
                        sending = false;
                        return;
                    }
                    next = outbox.Dequeue();
                }
                try
                {
                    await socket.SendAsync(new ArraySegment<byte>(next.bytes), next.text ? WebSocketMessageType.Text : WebSocketMessageType.Binary, true, stop.Token);
                }
                catch (Exception)
                {
                    lock (gate)
                    {
                        outbox.Clear();
                        sending = false;
                    }
                    return;
                }
            }
        }

        async Task Run(Uri url)
        {
            try
            {
                await socket.ConnectAsync(url, stop.Token);
                var chunk = new byte[NetLimits.RoomFrameCapBytes];
                var message = new System.IO.MemoryStream();
                while (!stop.IsCancellationRequested)
                {
                    var r = await socket.ReceiveAsync(new ArraySegment<byte>(chunk), stop.Token);
                    if (r.MessageType == WebSocketMessageType.Close) break;
                    message.Write(chunk, 0, r.Count);
                    if (!r.EndOfMessage) continue;
                    var bytes = message.ToArray();
                    message.SetLength(0);
                    if (r.MessageType == WebSocketMessageType.Text)
                    {
                        Push(NetInbound.Text, bytes);
                        continue;
                    }
                    var batch = NetProtocol.DecodeBatch(bytes);
                    if (batch.Ok) foreach (var f in batch.Value) Push(NetInbound.Frame, f);
                }
            }
            catch (Exception)
            {
                // closed or refused: reported below
            }
            if (!stop.IsCancellationRequested) Closed();
        }
#else
        bool Enqueue(byte[] bytes, bool text) => false;
#endif
    }
}
