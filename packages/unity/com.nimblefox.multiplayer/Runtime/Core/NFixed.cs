using System;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// Q32.32 fixed point in one <c>long</c> for lockstep simulations: the same bits on every machine,
    /// matching the TS SDK's NFixed bit for bit. Arithmetic is defined on the raw integers as
    /// protocol/: + and - wrap, * floors the 128-bit product, / truncates and saturates.
    /// </summary>
    public readonly struct NFixed : IEquatable<NFixed>, IComparable<NFixed>
    {
        /// <summary>The raw value: the number times 2^32.</summary>
        public readonly long Raw;

        NFixed(long raw) { Raw = raw; }

        public static readonly NFixed Zero = new NFixed(0);
        public static readonly NFixed One = new NFixed(1L << 32);

        public static NFixed FromRaw(long raw) => new NFixed(raw);
        public static NFixed FromInt(int n) => new NFixed((long)n << 32);
        public static NFixed FromRatio(int num, int den) => FromInt(num) / FromInt(den);

        public static NFixed operator +(NFixed a, NFixed b) => new NFixed(unchecked(a.Raw + b.Raw));
        public static NFixed operator -(NFixed a, NFixed b) => new NFixed(unchecked(a.Raw - b.Raw));
        public static NFixed operator -(NFixed a) => new NFixed(unchecked(-a.Raw));
        public static NFixed operator *(NFixed a, NFixed b) => new NFixed(Mul(a.Raw, b.Raw));
        public static NFixed operator /(NFixed a, NFixed b) => new NFixed(Div(a.Raw, b.Raw));

        public static bool operator ==(NFixed a, NFixed b) => a.Raw == b.Raw;
        public static bool operator !=(NFixed a, NFixed b) => a.Raw != b.Raw;
        public static bool operator <(NFixed a, NFixed b) => a.Raw < b.Raw;
        public static bool operator >(NFixed a, NFixed b) => a.Raw > b.Raw;
        public static bool operator <=(NFixed a, NFixed b) => a.Raw <= b.Raw;
        public static bool operator >=(NFixed a, NFixed b) => a.Raw >= b.Raw;

        public bool Equals(NFixed other) => Raw == other.Raw;
        public override bool Equals(object obj) => obj is NFixed other && Raw == other.Raw;
        public override int GetHashCode() => Raw.GetHashCode();
        public int CompareTo(NFixed other) => Raw.CompareTo(other.Raw);

        /// <summary>For logs only: a double is never used inside a simulation.</summary>
        public override string ToString() => (Raw / 4294967296.0).ToString("R", System.Globalization.CultureInfo.InvariantCulture);

        /// <summary>floor(sqrt(raw · 2^32)); 0 for values ≤ 0.</summary>
        public static NFixed Sqrt(NFixed a)
        {
            if (a.Raw <= 0) return Zero;
            ulong nHi = (ulong)a.Raw >> 32, nLo = (ulong)a.Raw << 32;
            ulong r = (ulong)Math.Sqrt(a.Raw * 4294967296.0); // within a few units of the answer; fixed exactly below
            while (Compare(Square(r), nHi, nLo) > 0) r--;
            while (Compare(Square(r + 1), nHi, nLo) <= 0) r++;
            return new NFixed((long)r);
        }

        public static NFixed Sin(NFixed a) => new NFixed(Wave(a.Raw, 0));
        public static NFixed Cos(NFixed a) => new NFixed(Wave(a.Raw, 1024));

        // ---- raw arithmetic --------------------------------------------------------------------------------------------

        static long Mul(long a, long b)
        {
            ulong hi = MulFull((ulong)a, (ulong)b, out ulong lo);
            // The unsigned product of the two's-complement bits, corrected to the signed 128-bit product.
            if (a < 0) hi = unchecked(hi - (ulong)b);
            if (b < 0) hi = unchecked(hi - (ulong)a);
            return unchecked((long)((hi << 32) | (lo >> 32)));
        }

        static long Div(long a, long b)
        {
            if (b == 0) return a > 0 ? long.MaxValue : a < 0 ? long.MinValue : 0;
            bool negative = (a < 0) != (b < 0);
            ulong ua = a < 0 ? unchecked((ulong)-a) : (ulong)a;
            ulong ub = b < 0 ? unchecked((ulong)-b) : (ulong)b;
            // (|a| << 32) / |b| as a 96-bit dividend.
            ulong nHi = ua >> 32, nLo = ua << 32;
            if (nHi >= ub) return negative ? long.MinValue : long.MaxValue; // the quotient needs more than 64 bits
            ulong q = nHi == 0 ? nLo / ub : Div128(nHi, nLo, ub);
            if (!negative) return q > long.MaxValue ? long.MaxValue : (long)q;
            return q >= 1UL << 63 ? long.MinValue : -(long)q;
        }

        /// <summary>(hi:lo) / d for hi &lt; d, so the quotient fits in 64 bits.</summary>
        static ulong Div128(ulong hi, ulong lo, ulong d)
        {
            ulong q = 0;
            for (int i = 0; i < 64; i++)
            {
                bool carry = (hi >> 63) != 0;
                hi = (hi << 1) | (lo >> 63);
                lo <<= 1;
                q <<= 1;
                if (carry || hi >= d) { hi = unchecked(hi - d); q |= 1; }
            }
            return q;
        }

        static ulong MulFull(ulong a, ulong b, out ulong lo)
        {
            ulong aLo = (uint)a, aHi = a >> 32, bLo = (uint)b, bHi = b >> 32;
            ulong ll = aLo * bLo, lh = aLo * bHi, hl = aHi * bLo, hh = aHi * bHi;
            ulong mid = (ll >> 32) + (uint)lh + (uint)hl;
            lo = (mid << 32) | (uint)ll;
            return hh + (lh >> 32) + (hl >> 32) + (mid >> 32);
        }

        static (ulong hi, ulong lo) Square(ulong r)
        {
            ulong hi = MulFull(r, r, out ulong lo);
            return (hi, lo);
        }

        static int Compare((ulong hi, ulong lo) x, ulong hi, ulong lo) =>
            x.hi != hi ? x.hi.CompareTo(hi) : x.lo.CompareTo(lo);

        // ---- sine and cosine by table ----------------------------------------------------------------------------------

        static readonly long[] Table = BuildTable();

        /// <summary>The full wave S[0..4095] from quarter-wave table.</summary>
        static long[] BuildTable()
        {
            var q = NFixedSinTable.Quarter;
            var s = new long[4096];
            for (int i = 0; i < 4096; i++)
            {
                int j = i & 1023;
                switch (i >> 10)
                {
                    case 0: s[i] = q[j]; break;
                    case 1: s[i] = q[1024 - j]; break;
                    case 2: s[i] = -q[j]; break;
                    default: s[i] = -q[1024 - j]; break;
                }
            }
            return s;
        }

        static long Wave(long a, int phase)
        {
            const long twoPi = NFixedSinTable.TwoPiRaw;
            long r = a % twoPi;
            if (r < 0) r += twoPi;
            long t = r * 4096;
            long seg = t / twoPi;
            long rem = t - seg * twoPi;
            long s0 = Table[(seg + phase) & 4095], s1 = Table[(seg + phase + 1) & 4095];
            return s0 + FloorDiv((s1 - s0) * rem, twoPi);
        }

        static long FloorDiv(long x, long d)
        {
            long q = x / d;
            return x % d != 0 && x < 0 ? q - 1 : q;
        }
    }
}
