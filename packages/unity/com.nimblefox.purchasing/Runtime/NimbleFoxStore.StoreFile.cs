#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using UnityEngine;

namespace NimbleFox.Purchasing
{
    // nimblefox-store.json as JsonUtility reads it: [Serializable] classes with public fields. A field the file leaves
    // out reads as null, empty or 0, as an empty one does, so here the two read alike.
#pragma warning disable 0649
    [Serializable]
    sealed class StoreFileShape
    {
        public StoreFileCoins coins;
        public StoreFileItem[] products;
    }

    [Serializable]
    sealed class StoreFileCoins
    {
        public string one;
        public string many;
        public int cents;
    }

    [Serializable]
    sealed class StoreFileItem
    {
        public string key;
        public string title;
        public string description;
        public string type;
        public string eur;
        public int coins;
    }
#pragma warning restore 0649

    // What the Editor's test store sells: each item with its price in cents, in coins (0 for one priced in euros) and
    // as players see it.
    sealed class TestItem
    {
        public string key, title, description, type, currency, text;
        public int cents, coins;
    }

    // The game's coins: their names and one coin's price in cents.
    sealed class TestCoins
    {
        public string one, many;
        public int cents;

        // "1 gem", "120 gems", "5,000 gems", as Nimble Fox writes a number of coins.
        public string Count(long count) => count.ToString("#,0", CultureInfo.InvariantCulture) + " " + (count == 1 ? one : many);
    }

    sealed class TestStock
    {
        public readonly List<TestItem> items = new List<TestItem>();
        public TestCoins coins;

        public TestItem Find(string key) => items.Find(item => item.key == key);
    }

    // The file's coins as read: valid, or every problem with them, keeping whichever names are valid for the items'
    // problems.
    sealed class CoinsRead
    {
        public TestCoins coins;
        public string one, many;
        public readonly List<string> problems = new List<string>();
    }

    // Why a line of words from the file isn't one: left out or blank, more than one line, or too long.
    enum LineFault
    {
        None,
        Missing,
        Lines,
        Long,
    }

    // nimblefox-store.json, as the Editor's test store reads it in Play mode (README.md's "Declaring items"). Nimble
    // Fox's own reader, the platform's own check, decides what sells once the game's owner
    // publishes a version with the file; this one follows its rules and words, so that Play mode sells what that
    // version would, and the Console warns of each problem the Publish dialog would list. JsonUtility can't tell apart
    // some of what Nimble Fox's reader does, such as a price written as a number rather than as text, or a field left
    // out from an empty one: where the two differ, only the Publish dialog counts.
    public static partial class NimbleFoxStore
    {
        // The file and Nimble Fox's limits for it, as Nimble Fox's server has them; the
        // platform's own tests check that they match. Plain
        // literals, for that test.
        internal const string StoreFileName = "nimblefox-store.json";
        const string StoreFilePath = "Assets/StreamingAssets/nimblefox-store.json";
        const int StoreFileMaxBytes = 65536;
        const int StoreItemsMax = 50;
        const int ItemTitleMax = 60;
        const int ItemDescriptionMax = 200;
        const int ItemPriceMinimumCents = 100;
        const int ItemPriceMaximumCents = 5000;
        const int ItemCoinsMinimumCents = 10;
        const int CoinNameMax = 20;
        const int CoinCentsMin = 1;
        const int CoinCentsMax = 100;
        const int StoreProblemsMax = 100;
        // Nimble Fox's patterns, as their sources are in JavaScript (the server's checks of one-line text, coin
        // names, prices and product keys), but for \z where they end in $,
        // which in .NET also matches before a final line break, so that "2.00\n" is refused there too. Each is read
        // with RegexOptions.CultureInvariant, the money word with IgnoreCase too, and never with ECMAScript, under
        // which .NET's \s matches only ASCII's spaces, where JavaScript's matches every space: "nimble fox" with a
        // no-break space would pass. One line: no control character, line or paragraph separator, or any of Unicode's
        // twelve bidirectional controls, written as escapes.
        const string NotOneLinePattern = @"[\p{Cc}\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]";
        const string CoinNameMoneySignPattern = @"\p{Sc}";
        const string CoinNameMoneyWordPattern =
            @"(?<![\p{L}\p{N}])(?:euros?|eur|cents?|dollars?|usd|pounds?|gbp|penny|pennies|pence|tokens?|nimble[\s_-]*fox(?:es)?)(?![\p{L}\p{N}])";
        const string EuroPattern = @"^([0-9]{1,6})(?:\.([0-9]{1,2}))?\z";
        const string ProductKeyPattern = @"^[a-z0-9][a-z0-9_.-]{0,63}\z";

        // What the file at `path` declares, as the test store sells it, with a Console line for each problem Nimble
        // Fox would find in it.
        static TestStock ReadStoreFile(string path)
        {
            try
            {
                if (!File.Exists(path))
                {
                    Debug.Log("Nimble Fox store: there's no " + StoreFilePath + " and NimbleFoxStore.TestProducts is empty, " +
                        "so the Editor's test store sells nothing.");
                    return new TestStock();
                }
                string unreadable;
                TestStock stock = null;
                var problems = new List<string>();
                if (new FileInfo(path).Length > StoreFileMaxBytes)
                    unreadable = StoreFileName + " is over " + StoreFileMaxBytes / 1024 + " KiB, the most it may be.";
                else
                {
                    StoreFileShape file = ParseStoreFile(File.ReadAllBytes(path), out unreadable);
                    if (file != null)
                        stock = Declared(file, problems, out unreadable);
                }
                if (stock == null)
                {
                    Debug.LogWarning("Nimble Fox store: " + unreadable + " Nimble Fox would sell none of its items or coins, " +
                        "so the Editor's test store sells nothing.");
                    return new TestStock();
                }
                foreach (string problem in Capped(problems))
                    Debug.LogWarning("Nimble Fox store: " + problem);
                if (stock.items.Count == 0 && stock.coins == null)
                    Debug.Log("Nimble Fox store: " + StoreFilePath + " declares nothing Nimble Fox would sell, so the Editor's " +
                        "test store sells nothing.");
                else
                    Debug.Log("Nimble Fox store: in Play mode the Editor's test store sells the " + stock.items.Count +
                        (stock.items.Count == 1 ? " item" : " items") + (stock.coins != null ? " and the " + stock.coins.many : "") +
                        " that " + StoreFilePath + " declares, approving every purchase at once, for nothing" +
                        (problems.Count > 0 ? ", and leaves out what the file's problems name, as Nimble Fox would" : "") +
                        ". Nimble Fox sells them once the game's owner publishes a version with the file.");
                return stock;
            }
            catch (Exception error)
            {
                Debug.LogWarning("Nimble Fox store: " + StoreFilePath + " couldn't be read (" + error.Message + "), so the " +
                    "Editor's test store sells nothing.");
                return new TestStock();
            }
        }

        // The file's JSON, or null with why Nimble Fox reads none of it. One byte order mark at its start is dropped,
        // as Nimble Fox's reader drops it.
        static StoreFileShape ParseStoreFile(byte[] bytes, out string unreadable)
        {
            unreadable = null;
            string text;
            try
            {
                text = new UTF8Encoding(false, true).GetString(bytes);
            }
            catch (ArgumentException)
            {
                unreadable = StoreFileName + " isn't saved as UTF-8 text.";
                return null;
            }
            if (text.Length > 0 && text[0] == '\uFEFF')
                text = text.Substring(1);
            StoreFileShape file = null;
            try
            {
                file = JsonUtility.FromJson<StoreFileShape>(text);
            }
            catch (Exception)
            {
                // Not JSON, or not JSON that JsonUtility reads as an object of these fields.
            }
            if (file == null)
                unreadable = StoreFileName + " isn't valid JSON.";
            return file;
        }

        // What the file declares, as checkStoreFile finds it: null, with why, where Nimble Fox reads none of it (no
        // products list, more than 50 items, a key twice); otherwise the items it would sell and its coins, if they
        // count, and every problem with the rest, in Nimble Fox's words.
        static TestStock Declared(StoreFileShape file, List<string> problems, out string unreadable)
        {
            unreadable = null;
            StoreFileItem[] entries = file.products;
            if (entries == null)
            {
                unreadable = StoreFileName + " has no \"products\" list.";
                return null;
            }
            if (entries.Length > StoreItemsMax)
            {
                unreadable = StoreFileName + " lists " + entries.Length + " items; a game sells at most " + StoreItemsMax + ".";
                return null;
            }
            var keys = new HashSet<string>();
            foreach (StoreFileItem entry in entries)
            {
                if (entry != null && !string.IsNullOrEmpty(entry.key) && !keys.Add(entry.key))
                {
                    unreadable = StoreFileName + " lists the key " + Quoted(entry.key) + " twice.";
                    return null;
                }
            }
            CoinsRead coins = CoinsLeftOut(file.coins) ? null : ReadCoins(file.coins);
            var stock = new TestStock();
            var entryProblems = new List<string>();
            for (int index = 0; index < entries.Length; index++)
            {
                TestItem item = ReadEntry(entries[index], index + 1, coins, entryProblems);
                if (item != null)
                    stock.items.Add(item);
            }
            if (coins != null)
                problems.AddRange(coins.problems);
            // The coins count only with an item priced in them that can be sold.
            if (coins?.coins != null && !stock.items.Exists(item => item.coins > 0))
                problems.Add(Capitalized(coins.coins.many) + " go on sale only with an item priced in them that can be sold.");
            else
                stock.coins = coins?.coins;
            problems.AddRange(entryProblems);
            return stock;
        }

        // JsonUtility may give coins the file leaves out as an empty instance rather than null.
        static bool CoinsLeftOut(StoreFileCoins coins) =>
            coins == null || (string.IsNullOrEmpty(coins.one) && string.IsNullOrEmpty(coins.many) && coins.cents == 0);

        static CoinsRead ReadCoins(StoreFileCoins value)
        {
            var read = new CoinsRead();
            read.one = CoinName(value.one, "one", read.problems);
            read.many = CoinName(value.many, "many", read.problems);
            if (value.cents < CoinCentsMin || value.cents > CoinCentsMax)
                read.problems.Add("One coin's price, \"cents\", must be a whole number of euro cents from " + CoinCentsMin +
                    " to " + CoinCentsMax + ".");
            if (read.problems.Count == 0)
                read.coins = new TestCoins { one = read.one, many = read.many, cents = value.cents };
            return read;
        }

        // A name of the coins, "one" or "many": one line of 1 to 20 characters, with no money sign and no word of real
        // money's or Nimble Fox's. Null, with the problem added, otherwise.
        static string CoinName(string raw, string field, List<string> problems)
        {
            string which = field == "one" ? "for one coin" : "for more than one";
            string text = Line(raw, CoinNameMax, out LineFault fault);
            if (fault == LineFault.Missing)
                problems.Add("The coins need \"" + field + "\", their name " + which + ", such as \"" + (field == "one" ? "gem" : "gems") + "\".");
            else if (fault == LineFault.Lines)
                problems.Add("The coins' name " + which + " has a line break or a control character.");
            else if (fault == LineFault.Long)
                problems.Add("The coins' name " + which + ", " + Quoted(raw) + ", is longer than " + CoinNameMax + " characters.");
            else if (Regex.IsMatch(text, CoinNameMoneySignPattern, RegexOptions.CultureInvariant))
                problems.Add("The coins' name " + which + ", " + Quoted(text) + ", has a money sign: coins aren't real money.");
            else if (Regex.IsMatch(text, CoinNameMoneyWordPattern, RegexOptions.CultureInvariant | RegexOptions.IgnoreCase))
                problems.Add("The coins' name " + which + ", " + Quoted(text) + ", is a word of real money's or Nimble Fox's: " +
                    "give the coins a name of the game's own.");
            else
                return text;
            return null;
        }

        // One entry: the item, or null with every rule it breaks added to `problems`, each naming it by its title,
        // else its key, else its place, as Nimble Fox's server does.
        static TestItem ReadEntry(StoreFileItem entry, int n, CoinsRead coins, List<string> problems)
        {
            if (entry == null)
            {
                problems.Add("Item " + n + " isn't written as {\"key\": …, \"title\": …}.");
                return null;
            }
            int before = problems.Count;
            string key = entry.key;
            bool keyed = IsProductKey(key);
            string title = Line(entry.title, ItemTitleMax, out LineFault titleFault);
            string label = title ?? (keyed ? key : "Item " + n);
            if (!keyed)
                problems.Add(key == "game"
                    ? "The key \"game\" is the game's own: give " + label + " another."
                    : key == CoinsKey
                        ? "The key \"coins\" is the coins' own: give " + label + " another."
                        : !string.IsNullOrEmpty(key)
                            ? label + "'s key, " + Quoted(key) + ", must be up to 64 lowercase letters, digits, dots, hyphens " +
                                "and underscores, starting with a letter or a digit."
                            : label + " has no key, the name the game buys it by, such as \"golden_hat\".");
            if (titleFault == LineFault.Missing)
                problems.Add(label + " has no title.");
            else if (titleFault == LineFault.Lines)
                problems.Add(label + "'s title has a line break or a control character.");
            else if (titleFault == LineFault.Long)
                problems.Add(label + "'s title is longer than " + ItemTitleMax + " characters.");
            string description = Line(entry.description, ItemDescriptionMax, out LineFault descriptionFault);
            if (descriptionFault == LineFault.Missing)
                problems.Add(label + " has no description: say exactly what it gives.");
            else if (descriptionFault == LineFault.Lines)
                problems.Add(label + "'s description has a line break or a control character.");
            else if (descriptionFault == LineFault.Long)
                problems.Add(label + "'s description is longer than " + ItemDescriptionMax + " characters.");
            if (entry.type != "consumable" && entry.type != NonConsumable)
                problems.Add(label + "'s type must be \"consumable\", used up once the game uses it, or \"nonConsumable\", kept.");
            bool euros = !string.IsNullOrEmpty(entry.eur), inCoins = entry.coins != 0;
            string word = coins?.many ?? "coins";
            int cents = 0;
            string text = null;
            if (euros && inCoins)
                problems.Add(label + " has both a euro and a " + (coins?.one ?? "coin") + " price: give it one.");
            else if (euros)
            {
                Match found = Regex.Match(entry.eur, EuroPattern, RegexOptions.CultureInvariant);
                if (!found.Success)
                    problems.Add(label + "'s price, \"eur\", must be euros as text with at most two decimals, such as \"2.00\".");
                else
                {
                    cents = int.Parse(found.Groups[1].Value, CultureInfo.InvariantCulture) * 100 +
                        (found.Groups[2].Success ? int.Parse(found.Groups[2].Value.PadRight(2, '0'), CultureInfo.InvariantCulture) : 0);
                    if (cents < ItemPriceMinimumCents || cents > ItemPriceMaximumCents)
                        problems.Add(label + " costs " + Euros(cents) + "; an item costs " + Euros(ItemPriceMinimumCents) + " to " +
                            Euros(ItemPriceMaximumCents) + ".");
                    else
                        text = EuroText(cents);
                }
            }
            else if (inCoins)
            {
                if (entry.coins < 1)
                    problems.Add(label + "'s price in " + word + " must be a whole number, 1 or more.");
                else if (coins == null)
                    problems.Add(label + " is priced in coins, but the file defines none.");
                else if (coins.coins == null)
                    problems.Add(label + " is priced in " + word + ", which can't be sold.");
                else
                {
                    // Coins times one coin's cents, as a long: an int's coins at 100 cents would overflow an int.
                    long worth = (long)entry.coins * coins.coins.cents;
                    if (worth < ItemCoinsMinimumCents || worth > ItemPriceMaximumCents)
                        problems.Add(label + " costs " + CoinPrice(entry.coins, coins.coins, worth) + "; an item priced in " + word +
                            " is worth " + Euros(ItemCoinsMinimumCents) + " to " + Euros(ItemPriceMaximumCents) + ".");
                    else
                    {
                        cents = (int)worth;
                        text = CoinPrice(entry.coins, coins.coins, worth);
                    }
                }
            }
            else
                problems.Add(label + " has no price: give it \"eur\", such as \"2.00\"" +
                    (coins?.coins != null ? ", or \"coins\", in " + coins.coins.many : "") + ".");
            if (problems.Count > before || text == null)
                return null;
            return new TestItem
            {
                key = key,
                title = title,
                description = description,
                type = entry.type,
                currency = "eur",
                cents = cents,
                coins = inCoins ? entry.coins : 0,
                text = text,
            };
        }

        // A product's key, as Nimble Fox's server checks it: never game, the game itself, or coins, the game's coins.
        static bool IsProductKey(string key) =>
            key != null && key != "game" && key != CoinsKey && Regex.IsMatch(key, ProductKeyPattern, RegexOptions.CultureInvariant);

        // A line of words from the file, as Nimble Fox's server reads it: trimmed as JavaScript trims, then 1
        // to `max` characters, counted as JavaScript counts them, in UTF-16 units, on one line. Null, with the fault,
        // otherwise.
        static string Line(string value, int max, out LineFault fault)
        {
            string text = Trimmed(value ?? "");
            fault = text.Length == 0 ? LineFault.Missing
                : Regex.IsMatch(text, NotOneLinePattern, RegexOptions.CultureInvariant) ? LineFault.Lines
                : text.Length > max ? LineFault.Long
                : LineFault.None;
            return fault == LineFault.None ? text : null;
        }

        // As JavaScript's trim(): its white space and line ends are .NET's, but for U+0085, which is a control
        // character there, and U+FEFF, which JavaScript trims too.
        static string Trimmed(string value)
        {
            int start = 0, end = value.Length;
            while (start < end && Blank(value[start]))
                start++;
            while (end > start && Blank(value[end - 1]))
                end--;
            return value.Substring(start, end - start);
        }

        static bool Blank(char c) => c == '\uFEFF' || (c != '\u0085' && char.IsWhiteSpace(c));

        // A value from the file as a problem quotes it: one clean line, without any character NotOneLinePattern
        // refuses, cut at 40 characters.
        static string Quoted(string text)
        {
            string clean = Regex.Replace(text ?? "", NotOneLinePattern, " ", RegexOptions.CultureInvariant);
            clean = Trimmed(Regex.Replace(clean, @"[\s\uFEFF]+", " ", RegexOptions.CultureInvariant));
            return "\"" + (clean.Length > 40 ? clean.Substring(0, 39) + "…" : clean) + "\"";
        }

        // At most StoreProblemsMax problems, the last saying how many more there are, as a version keeps them.
        static List<string> Capped(List<string> problems)
        {
            if (problems.Count <= StoreProblemsMax)
                return problems;
            List<string> kept = problems.GetRange(0, StoreProblemsMax - 1);
            kept.Add("And " + (problems.Count - kept.Count) + " more problems.");
            return kept;
        }

        // "Gems" at the start of a sentence.
        static string Capitalized(string text) =>
            text.Length == 0 ? text : text.Substring(0, 1).ToUpperInvariant() + text.Substring(1);

        // Euros to the cent, as the file's problems give them: "€1.00", "€1000.00".
        static string Euros(long cents) => "€" + (cents / 100m).ToString("0.00", CultureInfo.InvariantCulture);

        // Euros to the cent, as Nimble Fox's page writes a price: "€1.00", "€1,000.00".
        static string EuroText(long cents) => "€" + (cents / 100m).ToString("#,0.00", CultureInfo.InvariantCulture);

        // A price in coins with what it's worth, as Nimble Fox writes it: "120 gems (€1.20)".
        static string CoinPrice(long count, TestCoins coins, long worth) => coins.Count(count) + " (" + EuroText(worth) + ")";
    }
}
#endif
