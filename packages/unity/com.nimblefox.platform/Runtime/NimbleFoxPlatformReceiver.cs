using UnityEngine;
#if UNITY_WEBGL && !UNITY_EDITOR
using System.Runtime.InteropServices;
#endif

namespace NimbleFox.Platform
{
    /// <summary>
    /// The package's own GameObject, NimbleFoxPlatform, made on first use and kept across scenes: the .jslib's
    /// SendMessage finds it by name and hands it the bridge's answers and events.
    /// </summary>
    [AddComponentMenu("")]
    [DisallowMultipleComponent]
    public sealed class NimbleFoxPlatformReceiver : MonoBehaviour
    {
        const string ReceiverName = "NimbleFoxPlatform";

        /// <summary>A line from Nimble Fox's bridge: the package's own, not for games to call.</summary>
        public void OnMessage(string line) => NimbleFoxPlatform.Receive(line);

        // Play mode without a domain reload keeps static fields, so each Play starts afresh.
        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void Install()
        {
            NimbleFoxPlatform.Reset();
            NimbleFoxSaves.Reset();
            NimbleFoxPlatform.Start = Connect;
        }

        static NimbleFoxPlatform.IHost Connect()
        {
#if UNITY_WEBGL && !UNITY_EDITOR
            var holder = new GameObject(ReceiverName);
            DontDestroyOnLoad(holder);
            holder.AddComponent<NimbleFoxPlatformReceiver>();
            return NimbleFoxPlatformConnect() == 1 ? new Host() : null;
#else
            return null;
#endif
        }

#if UNITY_WEBGL && !UNITY_EDITOR
        sealed class Host : NimbleFoxPlatform.IHost
        {
            public void Request(int id, string target, string method, string argsJson) => NimbleFoxPlatformRequest(id, target, method, argsJson);
            public void Listen(int sub, string target, string evt) => NimbleFoxPlatformListen(sub, target, evt);
            public void Unlisten(int sub) => NimbleFoxPlatformUnlisten(sub);
        }

        // Runtime/Plugins/WebGL/NimbleFoxPlatform.jslib.
        [DllImport("__Internal")]
        static extern int NimbleFoxPlatformConnect();

        [DllImport("__Internal")]
        static extern void NimbleFoxPlatformRequest(int id, string target, string method, string args);

        [DllImport("__Internal")]
        static extern void NimbleFoxPlatformListen(int sub, string target, string evt);

        [DllImport("__Internal")]
        static extern void NimbleFoxPlatformUnlisten(int sub);
#endif
    }
}
