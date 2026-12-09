using System;

namespace NimbleFox.Multiplayer
{
    public struct NetVec2
    {
        public float X, Y;
        public NetVec2(float x, float y) { X = x; Y = y; }
    }

    public struct NetVec3
    {
        public float X, Y, Z;
        public NetVec3(float x, float y, float z) { X = x; Y = y; Z = z; }
    }

    public struct NetQuat
    {
        public float X, Y, Z, W;
        public NetQuat(float x, float y, float z, float w) { X = x; Y = y; Z = z; W = w; }
    }

    /// <summary>A value the schema can't carry, or bytes that aren't a valid encoding.</summary>
    public sealed class NetSchemaException : Exception
    {
        public NetSchemaException(string message) : base(message) { }
    }

    /// <summary>
    /// The schema's binary encoding, called by the generated NetSchema.cs
    /// and by a lockstep simulation's Save. Little-endian; varuints are minimal LEB128 of at most 5 bytes.
    /// </summary>
    public sealed class NetWriter
    {
        byte[] buffer = new byte[64];
        int length;

        public int Length => length;

        /// <summary>Empties the writer and keeps its buffer, so a writer reused every frame allocates nothing.</summary>
        public void Reset() => length = 0;

        /// <summary>Copies the bytes into <paramref name="target"/>, growing it only when too small; returns the length.</summary>
        internal int CopyTo(ref byte[] target)
        {
            if (target == null || target.Length < length) target = new byte[Math.Max(length, 64)];
            Buffer.BlockCopy(buffer, 0, target, 0, length);
            return length;
        }

        public byte[] ToArray()
        {
            var bytes = new byte[length];
            Buffer.BlockCopy(buffer, 0, bytes, 0, length);
            return bytes;
        }

        public void WriteBool(bool v) => Byte(v ? (byte)1 : (byte)0);

        /// <summary>v − min in 1, 2 or 4 bytes, by the width of max − min.</summary>
        public void WriteInt(int v, int min, int max)
        {
            if (min > max) throw new NetSchemaException("int range " + min + ".." + max);
            if (v < min || v > max) throw new NetSchemaException("int " + v + " outside " + min + ".." + max);
            Fixed((ulong)((long)v - min), NetCodec.IntWidth(min, max));
        }

        /// <summary>floor(v / precision + 0.5) as a zigzag varuint.</summary>
        public void WriteQuantized(float v, double precision)
        {
            if (!(precision > 0)) throw new NetSchemaException("precision " + precision);
            double q = Math.Floor(v / precision + 0.5);
            if (double.IsNaN(q) || q < int.MinValue || q > int.MaxValue) throw new NetSchemaException("float " + v + " out of range");
            int qi = (int)q;
            VarUInt(unchecked((uint)((qi << 1) ^ (qi >> 31))));
        }

        public void WriteVec2(NetVec2 v) { Float(v.X); Float(v.Y); }
        public void WriteVec3(NetVec3 v) { Float(v.X); Float(v.Y); Float(v.Z); }
        public void WriteQuat(NetQuat v) { Float(v.X); Float(v.Y); Float(v.Z); Float(v.W); }

        public void WriteEnum(int index, int count)
        {
            if (count < 1 || count > 256 || index < 0 || index >= count) throw new NetSchemaException("enum " + index + " of " + count);
            Byte((byte)index);
        }

        public void WriteId(string v)
        {
            if (!NetCodec.IsId(v)) throw new NetSchemaException("not an id");
            Byte((byte)v.Length);
            foreach (char c in v) Byte((byte)c);
        }

        public void WriteBytes(byte[] v, int max)
        {
            if (v == null || v.Length > max) throw new NetSchemaException("bytes over " + max);
            VarUInt((uint)v.Length);
            Reserve(v.Length);
            Buffer.BlockCopy(v, 0, buffer, length, v.Length);
            length += v.Length;
        }

        public void WriteCount(int count, int max)
        {
            if (count < 0 || count > max) throw new NetSchemaException("count " + count + " over " + max);
            VarUInt((uint)count);
        }

        /// <summary>Writes a map key, which must sort after <paramref name="previous"/>; returns it for the next call.</summary>
        public string WriteMapKey(string key, string previous)
        {
            if (previous != null && string.CompareOrdinal(previous, key) >= 0) throw new NetSchemaException("map keys out of order");
            if (!NetCodec.IsMapKey(key)) throw new NetSchemaException("not a map key");
            WriteId(key);
            return key;
        }

        // Raw writes for the level-2 payload headers, bitmaps and diffs (NetPayload).
        internal void WriteRawByte(byte b) => Byte(b);
        internal void WriteVarUInt(uint v) => VarUInt(v);
        internal void WriteU32(uint v) => Fixed(v, 4);
        internal void WriteF64(double v) => Fixed(unchecked((ulong)BitConverter.DoubleToInt64Bits(v)), 8);

        internal void WriteRaw(byte[] v, int offset, int count)
        {
            Reserve(count);
            Buffer.BlockCopy(v, offset, buffer, length, count);
            length += count;
        }

        /// <summary>Whether this writer holds the same bytes as <paramref name="other"/>.</summary>
        internal bool SameBytes(NetWriter other)
        {
            if (length != other.length) return false;
            for (int i = 0; i < length; i++) if (buffer[i] != other.buffer[i]) return false;
            return true;
        }

        internal void Append(NetWriter other) => WriteRaw(other.buffer, 0, other.length);

        void Float(float v)
        {
            if (float.IsNaN(v) || float.IsInfinity(v)) throw new NetSchemaException("not finite");
            Fixed(unchecked((uint)BitConverter.SingleToInt32Bits(v)), 4);
        }

        void VarUInt(uint v)
        {
            while (v >= 0x80) { Byte((byte)(v | 0x80)); v >>= 7; }
            Byte((byte)v);
        }

        void Fixed(ulong v, int width)
        {
            Reserve(width);
            for (int i = 0; i < width; i++) buffer[length++] = (byte)(v >> (8 * i));
        }

        void Byte(byte b)
        {
            Reserve(1);
            buffer[length++] = b;
        }

        void Reserve(int n)
        {
            if (length + n <= buffer.Length) return;
            Array.Resize(ref buffer, Math.Max(buffer.Length * 2, length + n));
        }
    }

    /// <summary>
    /// Reads what <see cref="NetWriter"/> writes. Every malformed input, truncation included, throws
    /// <see cref="NetSchemaException"/>; trailing bytes are the caller's <see cref="AtEnd"/> check.
    /// </summary>
    public sealed class NetReader
    {
        byte[] bytes;
        int length, position;

        public NetReader(byte[] bytes) : this(bytes, bytes?.Length ?? 0) { }

        /// <summary>Reads the first <paramref name="length"/> bytes of <paramref name="bytes"/>.</summary>
        public NetReader(byte[] bytes, int length) => Reset(bytes, length);

        /// <summary>Reads <c>bytes[offset .. end)</c>.</summary>
        internal NetReader(byte[] bytes, int offset, int end)
        {
            this.bytes = bytes;
            position = offset;
            length = end;
        }

        /// <summary>Starts reading another buffer, so a reader reused every rollback allocates nothing.</summary>
        public void Reset(byte[] bytes, int length)
        {
            if (bytes == null) throw new NetSchemaException("no bytes");
            if (length < 0 || length > bytes.Length) throw new NetSchemaException("length outside the buffer");
            this.bytes = bytes;
            this.length = length;
            position = 0;
        }

        public bool AtEnd => position == length;

        /// <summary>Bytes not read yet: a count above it is refused, and generated code never presizes beyond it.</summary>
        public int Remaining => length - position;

        public bool ReadBool()
        {
            byte b = Byte();
            if (b > 1) throw new NetSchemaException("bool " + b);
            return b == 1;
        }

        public int ReadInt(int min, int max)
        {
            if (min > max) throw new NetSchemaException("int range " + min + ".." + max);
            ulong u = Fixed(NetCodec.IntWidth(min, max));
            if (u > (ulong)((long)max - min)) throw new NetSchemaException("int outside " + min + ".." + max);
            return (int)(min + (long)u);
        }

        public float ReadQuantized(double precision)
        {
            if (!(precision > 0)) throw new NetSchemaException("precision " + precision);
            uint u = VarUInt();
            int q = (int)(u >> 1) ^ -(int)(u & 1);
            return (float)(q * precision);
        }

        public NetVec2 ReadVec2() => new NetVec2(Float(), Float());
        public NetVec3 ReadVec3() => new NetVec3(Float(), Float(), Float());
        public NetQuat ReadQuat() => new NetQuat(Float(), Float(), Float(), Float());

        public int ReadEnum(int count)
        {
            int i = Byte();
            if (i >= count) throw new NetSchemaException("enum " + i + " of " + count);
            return i;
        }

        public string ReadId()
        {
            int n = Byte();
            if (n < 1 || n > 64) throw new NetSchemaException("id length " + n);
            Need(n);
            var chars = new char[n];
            for (int i = 0; i < n; i++)
            {
                char c = (char)bytes[position++];
                if (!NetCodec.IsIdChar(c)) throw new NetSchemaException("not an id");
                chars[i] = c;
            }
            return new string(chars);
        }

        public byte[] ReadBytes(int max)
        {
            uint n = VarUInt();
            if (n > max) throw new NetSchemaException("bytes over " + max);
            Need((int)n);
            var v = new byte[n];
            Buffer.BlockCopy(bytes, position, v, 0, (int)n);
            position += (int)n;
            return v;
        }

        public int ReadCount(int max)
        {
            uint n = VarUInt();
            if (n > max) throw new NetSchemaException("count " + n + " over " + max);
            // Every element takes at least a byte (zero-byte elements are refused by the schema), so this is checked
            // before anything is allocated for them.
            if (n > Remaining) throw new NetSchemaException("count " + n + " over the bytes left");
            return (int)n;
        }

        public string ReadMapKey(string previous)
        {
            string key = ReadId();
            if (!NetCodec.IsMapKey(key)) throw new NetSchemaException("not a map key");
            if (previous != null && string.CompareOrdinal(previous, key) >= 0) throw new NetSchemaException("map keys out of order");
            return key;
        }

        // Raw reads for the level-2 payloads (NetPayload).
        internal byte ReadRawByte() => Byte();
        internal uint ReadVarUInt() => VarUInt();

        /// <summary>Skips <paramref name="n"/> bytes and returns where they start in <paramref name="buffer"/>, to read in place.</summary>
        internal int Take(int n, out byte[] buffer)
        {
            Need(n);
            buffer = bytes;
            int at = position;
            position += n;
            return at;
        }

        float Float()
        {
            float f = BitConverter.Int32BitsToSingle(unchecked((int)(uint)Fixed(4)));
            if (float.IsNaN(f) || float.IsInfinity(f)) throw new NetSchemaException("not finite");
            return f;
        }

        uint VarUInt()
        {
            ulong v = 0;
            for (int i = 0; i < 5; i++)
            {
                byte b = Byte();
                v |= (ulong)(b & 0x7F) << (7 * i);
                if ((b & 0x80) != 0) continue;
                if (i > 0 && b == 0) throw new NetSchemaException("varuint not minimal");
                if (v > uint.MaxValue) throw new NetSchemaException("varuint over 32 bits");
                return (uint)v;
            }
            throw new NetSchemaException("varuint over 5 bytes");
        }

        ulong Fixed(int width)
        {
            Need(width);
            ulong v = 0;
            for (int i = 0; i < width; i++) v |= (ulong)bytes[position++] << (8 * i);
            return v;
        }

        byte Byte()
        {
            Need(1);
            return bytes[position++];
        }

        void Need(int n)
        {
            if (n > length - position) throw new NetSchemaException("truncated");
        }
    }

    static class NetCodec
    {
        internal static int IntWidth(int min, int max)
        {
            long range = (long)max - min;
            return range <= 0xFF ? 1 : range <= 0xFFFF ? 2 : 4;
        }

        /// <summary>[A-Za-z0-9_:-]{1,64}.</summary>
        internal static bool IsId(string v)
        {
            if (v == null || v.Length < 1 || v.Length > 64) return false;
            foreach (char c in v) if (!IsIdChar(c)) return false;
            return true;
        }

        /// <summary>An id that isn't one of the keys that would reach a JS object's prototype.</summary>
        internal static bool IsMapKey(string key) => key != "__proto__" && key != "constructor" && key != "prototype";

        internal static bool IsIdChar(char c) =>
            (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == ':' || c == '-';
    }
}
