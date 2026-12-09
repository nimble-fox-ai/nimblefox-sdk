// Test support: fake port.

using System.Collections.Generic;
using System.Text.Json.Nodes;

namespace NimbleFox.Multiplayer.Tests
{
    internal sealed class FakePort : IMpPort
    {
        public readonly List<string> Posted = new List<string>();
        public readonly List<string> Copied = new List<string>();
        public bool CanCopy;
        /// <summary>The frame has a clipboard, but every write is refused (WebKit outside the player's gesture).</summary>
        public bool Refuses;
        readonly List<int> states = new List<int>();
        public bool Accepts = true;
        public int Loaded;
        public double Now = 1000;

        public bool PostText(string json)
        {
            if (!Accepts) return false;
            Posted.Add(json);
            return true;
        }

        public int TryCopy(string text)
        {
            if (!CanCopy) return 0;
            if (!Refuses) Copied.Add(text);
            states.Add(Refuses ? -1 : 1);
            return states.Count;
        }

        public int CopyState(int id) => id >= 1 && id <= states.Count ? states[id - 1] : -1;

        public void PostLoaded() => Loaded++;

        public double NowMs => Now;

        /// <summary>What the SDK posted, parsed.</summary>
        public List<JsonObject> Messages()
        {
            var all = new List<JsonObject>();
            foreach (var text in Posted) all.Add((JsonObject)JsonNode.Parse(text));
            return all;
        }

        /// <summary>The SDK's nf:mp:req messages, in order.</summary>
        public List<JsonObject> Requests() => Messages().FindAll(m => (string)m["type"] == "nf:mp:req");
    }
}
