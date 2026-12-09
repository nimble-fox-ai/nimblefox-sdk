using System;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// Raw DEFLATE (RFC 1951) for compressed level-2 payloads, in managed code: Unity WebGL builds have no native zlib
    /// behind <c>DeflateStream</c>, and the protocol needs exact refusals. Strict like TS inflater: a stream must
    /// end in a final block with no byte after it, and output stops as soon as it would pass the cap, so a
    /// decompression bomb costs at most the cap's work and about twice the cap in memory.
    /// </summary>
    sealed class Inflater
    {
        sealed class Bad : Exception { public Bad(string m) : base(m) { } }
        sealed class Full : Exception { }

        /// <summary>A canonical Huffman code: how many codes of each length, then the symbols in code order.</summary>
        sealed class Huffman
        {
            public readonly ushort[] Counts = new ushort[16];
            public ushort[] Symbols;
        }

        static readonly ushort[] LengthBase = { 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258 };
        static readonly byte[] LengthExtra = { 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0 };
        static readonly ushort[] DistBase = { 1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577 };
        static readonly byte[] DistExtra = { 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13 };
        /// <summary>The order code-length code lengths are sent in.</summary>
        static readonly byte[] ClOrder = { 16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15 };

        static readonly Huffman FixedLit, FixedDist;

        static Inflater()
        {
            var lengths = new byte[288];
            for (int i = 0; i < 288; i++) lengths[i] = (byte)(i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8);
            FixedLit = Build(lengths, 0, 288, out _);
            var dist = new byte[30];
            for (int i = 0; i < 30; i++) dist[i] = 5;
            FixedDist = Build(dist, 0, 30, out _);
        }

        readonly byte[] input;
        readonly int cap;
        int pos, bitCount;
        uint bitBuf;
        byte[] output;
        int length;

        Inflater(byte[] input, int cap)
        {
            this.input = input;
            this.cap = cap;
            output = new byte[(int)Math.Min(cap, Math.Max(1024L, input.Length * 4L))];
        }

        public static NetResult<byte[]> Run(byte[] bytes, int maxBytes)
        {
            if (bytes == null || maxBytes < 1) return NetResult<byte[]>.Failure(NetErrors.BadRequest);
            try
            {
                var inflater = new Inflater(bytes, maxBytes);
                inflater.Blocks();
                var result = new byte[inflater.length];
                Buffer.BlockCopy(inflater.output, 0, result, 0, inflater.length);
                return NetResult<byte[]>.Success(result);
            }
            catch (Full)
            {
                return NetResult<byte[]>.Failure(NetErrors.TooLarge);
            }
            catch (Bad)
            {
                return NetResult<byte[]>.Failure(NetErrors.BadRequest);
            }
            catch (Exception)
            {
                return NetResult<byte[]>.Failure(NetErrors.BadRequest); // e.g. no memory for a huge input: never thrown
            }
        }

        /// <summary>Builds a code from lengths; <paramref name="left"/> is how many codes are unused (0: complete).</summary>
        static Huffman Build(byte[] lengths, int offset, int n, out int left)
        {
            var h = new Huffman { Symbols = new ushort[n] };
            for (int s = 0; s < n; s++) h.Counts[lengths[offset + s]]++;
            left = 1;
            for (int len = 1; len < 16; len++)
            {
                left = left * 2 - h.Counts[len];
                if (left < 0) throw new Bad("over-subscribed code");
            }
            var offs = new ushort[16];
            for (int len = 1; len < 15; len++) offs[len + 1] = (ushort)(offs[len] + h.Counts[len]);
            for (int s = 0; s < n; s++)
                if (lengths[offset + s] != 0) h.Symbols[offs[lengths[offset + s]]++] = (ushort)s;
            if (h.Counts[0] == n) left = 0;
            return h;
        }

        int Bits(int n)
        {
            while (bitCount < n)
            {
                if (pos >= input.Length) throw new Bad("truncated stream");
                bitBuf |= (uint)input[pos++] << bitCount;
                bitCount += 8;
            }
            int v = (int)(bitBuf & ((1u << n) - 1));
            bitBuf >>= n;
            bitCount -= n;
            return v;
        }

        void Push(byte b)
        {
            if (length >= output.Length)
            {
                if (length >= cap) throw new Full();
                Array.Resize(ref output, (int)Math.Min(cap, output.Length * 2L));
            }
            output[length++] = b;
        }

        int Decode(Huffman h)
        {
            int code = 0, first = 0, index = 0;
            for (int len = 1; len < 16; len++)
            {
                code |= Bits(1);
                int count = h.Counts[len];
                if (code - count < first) return h.Symbols[index + (code - first)];
                index += count;
                first = (first + count) << 1;
                code <<= 1;
            }
            throw new Bad("bad code");
        }

        void Blocks()
        {
            if (input.Length == 0) throw new Bad("empty stream");
            int last = 0;
            while (last == 0)
            {
                last = Bits(1);
                int type = Bits(2);
                if (type == 0) Stored();
                else if (type == 1) Codes(FixedLit, FixedDist);
                else if (type == 2) Dynamic();
                else throw new Bad("reserved block type");
            }
            if (pos != input.Length) throw new Bad("bytes after the final block");
        }

        void Stored()
        {
            bitBuf = 0;
            bitCount = 0;
            if (pos + 4 > input.Length) throw new Bad("truncated stored block");
            int len = input[pos] | input[pos + 1] << 8;
            int nlen = input[pos + 2] | input[pos + 3] << 8;
            pos += 4;
            if (len != (~nlen & 0xFFFF)) throw new Bad("stored block LEN and NLEN disagree");
            // The bytes present count against the cap before the truncation is refused, as TS inflater does.
            int available = Math.Min(len, input.Length - pos);
            for (int i = 0; i < available; i++) Push(input[pos + i]);
            pos += available;
            if (available < len) throw new Bad("truncated stored block");
        }

        void Dynamic()
        {
            int nlen = Bits(5) + 257, ndist = Bits(5) + 1, ncode = Bits(4) + 4;
            if (nlen > 286 || ndist > 30) throw new Bad("too many length or distance codes");
            var lengths = new byte[320];
            for (int i = 0; i < ncode; i++) lengths[ClOrder[i]] = (byte)Bits(3);
            var cl = Build(lengths, 0, 19, out int clLeft);
            if (clLeft != 0) throw new Bad("incomplete code-length code");
            Array.Clear(lengths, 0, lengths.Length);
            for (int i = 0; i < nlen + ndist;)
            {
                int sym = Decode(cl);
                if (sym < 16)
                {
                    lengths[i++] = (byte)sym;
                    continue;
                }
                byte len = 0;
                int repeat;
                if (sym == 16)
                {
                    if (i == 0) throw new Bad("repeat with no previous length");
                    len = lengths[i - 1];
                    repeat = 3 + Bits(2);
                }
                else if (sym == 17) repeat = 3 + Bits(3);
                else repeat = 11 + Bits(7);
                if (i + repeat > nlen + ndist) throw new Bad("too many lengths");
                while (repeat-- > 0) lengths[i++] = len;
            }
            if (lengths[256] == 0) throw new Bad("no end-of-block code");
            // Incomplete codes are allowed only for a single code of length 1 (RFC 1951, as zlib reads it).
            var lit = Build(lengths, 0, nlen, out int litLeft);
            if (litLeft > 0 && !(lit.Counts[1] == 1 && nlen - lit.Counts[0] == 1)) throw new Bad("incomplete literal/length code");
            var dist = Build(lengths, nlen, ndist, out int distLeft);
            if (distLeft > 0 && !(dist.Counts[1] == 1 && ndist - dist.Counts[0] == 1)) throw new Bad("incomplete distance code");
            Codes(lit, dist);
        }

        void Codes(Huffman lit, Huffman dist)
        {
            while (true)
            {
                int sym = Decode(lit);
                if (sym < 256)
                {
                    Push((byte)sym);
                    continue;
                }
                if (sym == 256) return;
                sym -= 257;
                if (sym >= 29) throw new Bad("bad length symbol");
                int len = LengthBase[sym] + Bits(LengthExtra[sym]);
                int ds = Decode(dist);
                if (ds >= 30) throw new Bad("bad distance symbol");
                int d = DistBase[ds] + Bits(DistExtra[ds]);
                if (d > length) throw new Bad("distance before the output's start");
                for (int i = 0; i < len; i++) Push(output[length - d]);
            }
        }
    }
}
