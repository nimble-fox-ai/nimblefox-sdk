using System.Collections.Generic;
using System.Text;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// A strict RFC 8259 check that a text is one JSON object, reading only its top-level <c>type</c>.
    /// netstandard2.1 has no JSON parser without a NuGet dependency, and a control message needs only this much.
    /// Iterative, so 64 KiB of nesting can't overflow the stack.
    /// </summary>
    static class JsonObjectCheck
    {
        static readonly string[] words = { "true", "false", "null" };

        public static bool TryRead(string s, out string type)
        {
            type = null;
            int i = 0;
            SkipSpace(s, ref i);
            if (i >= s.Length || s[i] != '{') return false;

            var open = new Stack<char>();
            bool typeValueNext = false;
            // Each pass reads one value at s[i]; containers push and continue with their first member.
            while (true)
            {
                bool isType = typeValueNext;
                typeValueNext = false;
                if (i >= s.Length) return false;
                char c = s[i];
                if (c == '{' || c == '[')
                {
                    if (isType) type = null;
                    open.Push(c);
                    i++;
                    SkipSpace(s, ref i);
                    char close = c == '{' ? '}' : ']';
                    if (i < s.Length && s[i] == close)
                    {
                        open.Pop();
                        i++;
                    }
                    else if (c == '{')
                    {
                        if (!Member(s, ref i, open.Count, out typeValueNext)) return false;
                        continue;
                    }
                    else continue;
                }
                else if (c == '"')
                {
                    bool keep = isType;
                    if (!String(s, ref i, keep, out string value)) return false;
                    if (keep) type = value;
                }
                else
                {
                    if (!Scalar(s, ref i)) return false;
                    if (isType) type = null;
                }

                // After a value: close containers or move to the next member or item.
                while (true)
                {
                    SkipSpace(s, ref i);
                    if (open.Count == 0) return i == s.Length;
                    if (i >= s.Length) return false;
                    char top = open.Peek();
                    if (s[i] == ',')
                    {
                        i++;
                        SkipSpace(s, ref i);
                        if (top == '{' && !Member(s, ref i, open.Count, out typeValueNext)) return false;
                        break;
                    }
                    if (s[i] != (top == '{' ? '}' : ']')) return false;
                    open.Pop();
                    i++;
                }
            }
        }

        /// <summary>A member's key and colon; says whether its value is the top-level <c>type</c>.</summary>
        static bool Member(string s, ref int i, int depth, out bool isType)
        {
            isType = false;
            if (i >= s.Length || s[i] != '"') return false;
            if (!String(s, ref i, depth == 1, out string key)) return false;
            SkipSpace(s, ref i);
            if (i >= s.Length || s[i] != ':') return false;
            i++;
            SkipSpace(s, ref i);
            isType = depth == 1 && key == "type";
            return true;
        }

        static bool String(string s, ref int i, bool keep, out string value)
        {
            value = null;
            var sb = keep ? new StringBuilder() : null;
            for (i++; i < s.Length; i++)
            {
                char c = s[i];
                if (c == '"')
                {
                    i++;
                    value = sb?.ToString();
                    return true;
                }
                if (c < 0x20) return false;
                if (c != '\\')
                {
                    sb?.Append(c);
                    continue;
                }
                if (++i >= s.Length) return false;
                switch (s[i])
                {
                    case '"': sb?.Append('"'); break;
                    case '\\': sb?.Append('\\'); break;
                    case '/': sb?.Append('/'); break;
                    case 'b': sb?.Append('\b'); break;
                    case 'f': sb?.Append('\f'); break;
                    case 'n': sb?.Append('\n'); break;
                    case 'r': sb?.Append('\r'); break;
                    case 't': sb?.Append('\t'); break;
                    case 'u':
                        if (i + 4 >= s.Length) return false;
                        int code = 0;
                        for (int k = 1; k <= 4; k++)
                        {
                            int d = Hex(s[i + k]);
                            if (d < 0) return false;
                            code = code * 16 + d;
                        }
                        sb?.Append((char)code);
                        i += 4;
                        break;
                    default: return false;
                }
            }
            return false;
        }

        /// <summary>A number, true, false or null.</summary>
        static bool Scalar(string s, ref int i)
        {
            foreach (var word in words)
                if (string.CompareOrdinal(s, i, word, 0, word.Length) == 0)
                {
                    i += word.Length;
                    return true;
                }
            if (s[i] == '-') i++;
            if (i >= s.Length) return false;
            if (s[i] == '0') i++;
            else if (!Digits(s, ref i)) return false;
            if (i < s.Length && s[i] == '.')
            {
                i++;
                if (!Digits(s, ref i)) return false;
            }
            if (i < s.Length && (s[i] == 'e' || s[i] == 'E'))
            {
                i++;
                if (i < s.Length && (s[i] == '+' || s[i] == '-')) i++;
                if (!Digits(s, ref i)) return false;
            }
            return true;
        }

        static bool Digits(string s, ref int i)
        {
            int start = i;
            while (i < s.Length && s[i] >= '0' && s[i] <= '9') i++;
            return i > start;
        }

        static int Hex(char c) =>
            c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;

        static void SkipSpace(string s, ref int i)
        {
            while (i < s.Length && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r')) i++;
        }
    }
}
