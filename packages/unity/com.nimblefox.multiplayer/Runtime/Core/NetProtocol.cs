using System;
using System.Collections.Generic;
using System.Text;

namespace NimbleFox.Multiplayer
{
    /// <summary>Which way a data frame travels: up (game → parent → server) or down (server → parent → game).</summary>
    public enum NetDirection { Up, Down }

    /// <summary>A data frame. <see cref="From"/> is the sender's slot on down frames (0xFFFF = the server).</summary>
    public sealed class NetFrame
    {
        public int Kind { get; set; }
        public bool Reliable { get; set; }
        public bool LatestWins { get; set; }
        public bool Compressed { get; set; }

        /// <summary>The payload is JSON (flag bit 3): only on down frames of kinds 2 and 4.</summary>
        public bool Json { get; set; }

        public int Channel { get; set; }
        public uint Seq { get; set; }
        public int? From { get; set; }
        public byte[] Payload { get; set; } = Array.Empty<byte>();
    }

    /// <summary>A result that can fail with a error code.</summary>
    public struct NetResult<T>
    {
        public bool Ok { get; }
        public string Code { get; }
        public T Value { get; }

        NetResult(bool ok, string code, T value) { Ok = ok; Code = code; Value = value; }

        public static NetResult<T> Success(T value) => new NetResult<T>(true, null, value);
        public static NetResult<T> Failure(string code) => new NetResult<T>(false, code, default);
    }

    /// <summary>One entry of an ack payload: every reliable frame on <see cref="Channel"/> up to <see cref="UpToSeq"/>.</summary>
    public struct NetAck
    {
        public int Channel { get; }
        public uint UpToSeq { get; }

        public NetAck(int channel, uint upToSeq) { Channel = channel; UpToSeq = upToSeq; }
    }

    public struct NetCloseInfo
    {
        public string Reason { get; }
        public bool Reconnect { get; }

        /// <summary>The server asked clients to slow down: the first reconnect waits ReconnectMaxMs (jittered).</summary>
        public bool Backoff { get; }

        public NetCloseInfo(string reason, bool reconnect, bool backoff = false)
        {
            Reason = reason;
            Reconnect = reconnect;
            Backoff = backoff;
        }
    }

    /// <summary>The protocol's numeric limits, as in LIMITS.</summary>
    public static class NetLimits
    {
        public const int RoomFrameCapBytes = 65536;
        public const int MaxMessageBytes = 16384;
        public const int SocialChunkBytes = 16384;
        public const int GhostMaxBytes = 65536;
        public const int SnapshotMaxBytes = 262144;
        public const int MaxMessagesPerSecond = 60;
        public const int MaxInputHz = 60;
        /// <summary>The protocol's SPECTATOR_ACTIONS: one action's JSON, how often one spectator may act, and
        /// the most spectators an action mode may have.</summary>
        public const int SpectatorActionMaxBytes = 256;
        public const int SpectatorActionIntervalMs = 5000;
        public const int MaxActionSpectators = 120;
        public const int BackpressureUnreliableBytes = 65536;
        public const int BackpressureReliableBytes = 262144;
        public const int OutboundQueueBytes = 262144;
        public const int HeartbeatIntervalMs = 20000;
        public const int PongDeadlineMs = 10000;
        public const int ReconnectMinMs = 250;
        public const int ReconnectMaxMs = 10000;
        public const int SeatHeldMs = 120000;
        public const int TicketLifetimeS = 60;
        public const int ClockSkewS = 5;
        public const int ReservationGraceS = 5;
        public const int MaxReservationsPerPrincipal = 3;
        public const int PaletteSize = 12;
        public const int RequestTimeoutMs = 10000;
    }

    /// <summary>The error table: 22, ACCOUNT_EGRESS and SDK 2.0's five.</summary>
    public static class NetErrors
    {
        public const string UnsupportedProtocol = "UNSUPPORTED_PROTOCOL";
        public const string BadRequest = "BAD_REQUEST";
        public const string TooLarge = "TOO_LARGE";

        static readonly string[] retryable = { "RATE_LIMITED", "BACKPRESSURE", "NO_REGION", "NETWORK", "SERVER_ERROR", "TIMEOUT", "ACCOUNT_EGRESS", "SERVER_ASLEEP_RETRY" };

        public static IReadOnlyList<string> Codes { get; } = new[]
        {
            UnsupportedProtocol, BadRequest, "NOT_IN_ROOM", TooLarge, "RATE_LIMITED", "BACKPRESSURE", "HOST_ONLY",
            "ROOM_NOT_FOUND", "ROOM_FULL", "ROOM_STARTED", "VERSION_MISMATCH", "MODE_UNKNOWN", "SIGN_IN_REQUIRED",
            "NOT_ALLOWED", "MULTIPLAYER_OFF", "GAME_BUDGET", "NO_REGION", "NETWORK", "SERVER_ERROR", "SCRIPT_ERROR",
            "KICKED", "TIMEOUT", "ACCOUNT_EGRESS", "BAD_META", "SERVER_ASLEEP_RETRY", "ALREADY_IN_ROOM", "UNSUPPORTED", "STATE_FULL",
        };

        public static bool IsRetryable(string code) => Array.IndexOf(retryable, code) >= 0;
    }

    /// <summary>
    /// The client side of the wire protocol: data frames, room-socket batches, text control
    /// messages, acks, close codes and social chunking. Semantics are protocol/.
    /// </summary>
    public static class NetProtocol
    {
        public const int ProtocolVersion = 1;

        const int UpHeaderBytes = 8, DownHeaderBytes = 10;
        const int FlagReliable = 1, FlagLatestWins = 2, FlagCompressed = 4, FlagJson = 8;
        const int KindInput = 1, KindStatePatch = 3, KindSnapshot = 4, KindAck = 5;

        /// <summary>The <c>nf-mp-v&lt;N&gt;</c> subprotocol the SDK offers for protocol N.</summary>
        public static string Subprotocol(int protocol) => "nf-mp-v" + protocol;

        public static NetResult<NetFrame> DecodeFrame(byte[] bytes, NetDirection direction, int maxMessageBytes = NetLimits.MaxMessageBytes)
        {
            int header = direction == NetDirection.Down ? DownHeaderBytes : UpHeaderBytes;
            if (bytes == null || bytes.Length < header) return NetResult<NetFrame>.Failure(NetErrors.BadRequest);
            int kind = bytes[0], flags = bytes[1];
            int channel = bytes[2] | bytes[3] << 8;
            uint seq = (uint)(bytes[4] | bytes[5] << 8 | bytes[6] << 16 | bytes[7] << 24);
            int? from = direction == NetDirection.Down ? bytes[8] | bytes[9] << 8 : (int?)null;
            string refusal = Refusal(kind, flags, channel, seq, bytes.Length - header, direction, maxMessageBytes);
            if (refusal != null) return NetResult<NetFrame>.Failure(refusal);
            var payload = new byte[bytes.Length - header];
            Buffer.BlockCopy(bytes, header, payload, 0, payload.Length);
            return NetResult<NetFrame>.Success(new NetFrame
            {
                Kind = kind,
                Reliable = (flags & FlagReliable) != 0,
                LatestWins = (flags & FlagLatestWins) != 0,
                Compressed = (flags & FlagCompressed) != 0,
                Json = (flags & FlagJson) != 0,
                Channel = channel,
                Seq = seq,
                From = from,
                Payload = payload,
            });
        }

        /// <summary>Encodes a frame; throws <see cref="ArgumentException"/> for any frame <see cref="DecodeFrame"/> would refuse.</summary>
        public static byte[] EncodeFrame(NetFrame frame, NetDirection direction)
        {
            if (frame == null) throw new ArgumentNullException(nameof(frame));
            if (frame.Payload == null) throw new ArgumentException("no payload", nameof(frame));
            if (frame.Kind < 0 || frame.Kind > 0xFF || frame.Channel < 0 || frame.Channel > 0xFFFF)
                throw new ArgumentException("kind or channel out of range", nameof(frame));
            bool down = direction == NetDirection.Down;
            if (down != frame.From.HasValue) throw new ArgumentException(down ? "down frames carry From" : "up frames carry no From", nameof(frame));
            if (down && (frame.From < 0 || frame.From > 0xFFFF)) throw new ArgumentException("From out of range", nameof(frame));
            int flags = (frame.Reliable ? FlagReliable : 0) | (frame.LatestWins ? FlagLatestWins : 0) | (frame.Compressed ? FlagCompressed : 0)
                | (frame.Json ? FlagJson : 0);
            string refusal = Refusal(frame.Kind, flags, frame.Channel, frame.Seq, frame.Payload.Length, direction, NetLimits.MaxMessageBytes);
            if (refusal != null) throw new ArgumentException(refusal + ": the frame breaks the wire protocol's frame rules", nameof(frame));

            int header = down ? DownHeaderBytes : UpHeaderBytes;
            var bytes = new byte[header + frame.Payload.Length];
            bytes[0] = (byte)frame.Kind;
            bytes[1] = (byte)flags;
            bytes[2] = (byte)frame.Channel;
            bytes[3] = (byte)(frame.Channel >> 8);
            WriteU32(bytes, 4, frame.Seq);
            if (down)
            {
                bytes[8] = (byte)frame.From.Value;
                bytes[9] = (byte)(frame.From.Value >> 8);
            }
            Buffer.BlockCopy(frame.Payload, 0, bytes, header, frame.Payload.Length);
            return bytes;
        }

        /// <summary>The rule a frame breaks, or null.</summary>
        static string Refusal(int kind, int flags, int channel, uint seq, int payloadLength, NetDirection direction, int maxMessageBytes)
        {
            bool reliable = (flags & FlagReliable) != 0, up = direction == NetDirection.Up;
            if (kind < KindInput || kind > KindAck) return NetErrors.BadRequest;
            // Bit 3 (json) exists on down frames of kinds 2 and 4 only; going up it is an unknown bit.
            int known = FlagReliable | FlagLatestWins | FlagCompressed | (up ? 0 : FlagJson);
            if ((flags & ~known) != 0) return NetErrors.BadRequest;
            if ((flags & FlagJson) != 0 && kind != 2 && kind != KindSnapshot) return NetErrors.BadRequest;
            if (reliable && (flags & FlagLatestWins) != 0) return NetErrors.BadRequest;
            if (reliable ? seq == 0 : seq != 0) return NetErrors.BadRequest;
            if (up && kind == KindSnapshot) return NetErrors.BadRequest;
            if (up && kind <= KindStatePatch && channel == 0) return NetErrors.BadRequest;
            if (kind == KindAck && channel != 0) return NetErrors.BadRequest;
            if ((long)(up ? UpHeaderBytes : DownHeaderBytes) + payloadLength > NetLimits.RoomFrameCapBytes) return NetErrors.TooLarge;
            if (up && payloadLength > maxMessageBytes) return NetErrors.TooLarge;
            return null;
        }

        /// <summary>
        /// Packs frames into binary room-socket messages of <c>[u32 length][frame]</c> records, filling each greedily in
        /// order up to <paramref name="cap"/> bytes.
        /// </summary>
        public static NetResult<List<byte[]>> EncodeBatch(IReadOnlyList<byte[]> frames, int cap = NetLimits.RoomFrameCapBytes)
        {
            var messages = new List<byte[]>();
            var current = new List<byte[]>();
            int size = 0;
            foreach (var frame in frames)
            {
                if (frame == null || frame.Length == 0) return NetResult<List<byte[]>>.Failure(NetErrors.BadRequest);
                long record = 4L + frame.Length;
                if (record > cap) return NetResult<List<byte[]>>.Failure(NetErrors.TooLarge);
                if (size + record > cap)
                {
                    messages.Add(Pack(current, size));
                    current.Clear();
                    size = 0;
                }
                current.Add(frame);
                size += (int)record;
            }
            if (current.Count > 0) messages.Add(Pack(current, size));
            return NetResult<List<byte[]>>.Success(messages);
        }

        static byte[] Pack(List<byte[]> frames, int size)
        {
            var message = new byte[size];
            int at = 0;
            foreach (var frame in frames)
            {
                WriteU32(message, at, (uint)frame.Length);
                Buffer.BlockCopy(frame, 0, message, at + 4, frame.Length);
                at += 4 + frame.Length;
            }
            return message;
        }

        /// <summary>Splits a binary room-socket message into its frames, without parsing them.</summary>
        public static NetResult<List<byte[]>> DecodeBatch(byte[] message, int cap = NetLimits.RoomFrameCapBytes)
        {
            if (message == null || message.Length == 0) return NetResult<List<byte[]>>.Failure(NetErrors.BadRequest);
            if (message.Length > cap) return NetResult<List<byte[]>>.Failure(NetErrors.TooLarge);
            var frames = new List<byte[]>();
            for (int at = 0; at < message.Length;)
            {
                if (message.Length - at < 4) return NetResult<List<byte[]>>.Failure(NetErrors.BadRequest);
                uint length = (uint)(message[at] | message[at + 1] << 8 | message[at + 2] << 16 | message[at + 3] << 24);
                at += 4;
                if (length == 0 || length > message.Length - at) return NetResult<List<byte[]>>.Failure(NetErrors.BadRequest);
                var frame = new byte[length];
                Buffer.BlockCopy(message, at, frame, 0, (int)length);
                frames.Add(frame);
                at += (int)length;
            }
            return NetResult<List<byte[]>>.Success(frames);
        }

        /// <summary>
        /// Checks a text room-socket message: at most <paramref name="cap"/> bytes of UTF-8 holding one JSON object.
        /// <c>Value</c> is its <c>type</c> when that is a string, else null.
        /// </summary>
        public static NetResult<string> DecodeText(string text, int cap = NetLimits.RoomFrameCapBytes)
        {
            if (text == null) return NetResult<string>.Failure(NetErrors.BadRequest);
            if (Encoding.UTF8.GetByteCount(text) > cap) return NetResult<string>.Failure(NetErrors.TooLarge);
            return JsonObjectCheck.TryRead(text, out string type)
                ? NetResult<string>.Success(type)
                : NetResult<string>.Failure(NetErrors.BadRequest);
        }

        /// <summary>An ack payload: <c>[channel u16][upToSeq u32]</c> entries, channels ascending and ≥ 1.</summary>
        public static byte[] EncodeAcks(IReadOnlyList<NetAck> acks)
        {
            if (acks == null || acks.Count == 0) throw new ArgumentException("no acks", nameof(acks));
            var bytes = new byte[acks.Count * 6];
            int previous = 0;
            for (int i = 0; i < acks.Count; i++)
            {
                var a = acks[i];
                if (a.Channel <= previous || a.Channel > 0xFFFF) throw new ArgumentException("ack channels must be ascending and 1-65535", nameof(acks));
                previous = a.Channel;
                bytes[i * 6] = (byte)a.Channel;
                bytes[i * 6 + 1] = (byte)(a.Channel >> 8);
                WriteU32(bytes, i * 6 + 2, a.UpToSeq);
            }
            return bytes;
        }

        public static NetResult<List<NetAck>> DecodeAcks(byte[] payload)
        {
            if (payload == null || payload.Length == 0 || payload.Length % 6 != 0) return NetResult<List<NetAck>>.Failure(NetErrors.BadRequest);
            var acks = new List<NetAck>(payload.Length / 6);
            int previous = 0;
            for (int at = 0; at < payload.Length; at += 6)
            {
                int channel = payload[at] | payload[at + 1] << 8;
                if (channel <= previous) return NetResult<List<NetAck>>.Failure(NetErrors.BadRequest);
                previous = channel;
                acks.Add(new NetAck(channel, (uint)(payload[at + 2] | payload[at + 3] << 8 | payload[at + 4] << 16 | payload[at + 5] << 24)));
            }
            return NetResult<List<NetAck>>.Success(acks);
        }

        /// <summary>What a WebSocket close code means and whether to reconnect (with a fresh ticket).</summary>
        public static NetCloseInfo CloseReason(int code)
        {
            switch (code)
            {
                case 1000: return new NetCloseInfo("normal", false);
                case 1001: return new NetCloseInfo("going_away", true);
                case 1005: return new NetCloseInfo("no_status", true); // what browsers report for a close without a code
                case 1006: return new NetCloseInfo("abnormal", true);
                case 1009: return new NetCloseInfo("too_large", false);
                case 1011: return new NetCloseInfo("server_error", true);
                case 1012: return new NetCloseInfo("service_restart", true); // the service restarted
                case 1013: return new NetCloseInfo("try_again_later", true, backoff: true);
                case 4000: return new NetCloseInfo("room_closed", false);
                case 4001: return new NetCloseInfo("ticket_refused", false);
                case 4003: return new NetCloseInfo("kicked", false);
                case 4008: return new NetCloseInfo("slow_reader", true);
                case 4009: return new NetCloseInfo("superseded", false); // another tab took the seat
                default: return new NetCloseInfo("unknown", false);
            }
        }

        /// <summary>Splits a ghost or snapshot payload into <c>nf:social:chunk</c> pieces of at most 16 KiB, in order.</summary>
        public static NetResult<List<byte[]>> ChunkSocialPayload(string kind, byte[] bytes)
        {
            int max = kind == "ghost" ? NetLimits.GhostMaxBytes : kind == "snapshot" ? NetLimits.SnapshotMaxBytes : -1;
            if (max < 0 || bytes == null || bytes.Length == 0) return NetResult<List<byte[]>>.Failure(NetErrors.BadRequest);
            if (bytes.Length > max) return NetResult<List<byte[]>>.Failure(NetErrors.TooLarge);
            var chunks = new List<byte[]>();
            for (int at = 0; at < bytes.Length; at += NetLimits.SocialChunkBytes)
            {
                var chunk = new byte[Math.Min(NetLimits.SocialChunkBytes, bytes.Length - at)];
                Buffer.BlockCopy(bytes, at, chunk, 0, chunk.Length);
                chunks.Add(chunk);
            }
            return NetResult<List<byte[]>>.Success(chunks);
        }

        static void WriteU32(byte[] bytes, int at, uint v)
        {
            bytes[at] = (byte)v;
            bytes[at + 1] = (byte)(v >> 8);
            bytes[at + 2] = (byte)(v >> 16);
            bytes[at + 3] = (byte)(v >> 24);
        }
    }
}
