using System;
#if UNITY_WEBGL && !UNITY_EDITOR
using System.Runtime.InteropServices;
#endif

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// The WebGL transport over <c>Plugins/WebGL/NimbleMultiplayer.jslib</c>. The <c>.jslib</c> takes the
    /// room's port from <c>__nfRoom</c>, says <c>nf:room:init</c> with the hello's nonce, and keeps everything that
    /// arrives in a JS queue that C# polls (bounded while the tab is hidden); nothing calls into C#. Each call passes
    /// a reused <c>byte[]</c>, which IL2CPP hands to JS as a pointer into the heap, so nothing is allocated per message.
    /// The page holds the game's one room connection, so every frame and message goes over the port.
    /// In the Editor and other platforms these types exist but can't start (use <see cref="EditorTransport"/>).
    /// </summary>
    public abstract class WebGLTransport : ITransport
    {
        /// <summary>The <c>sdk</c> of <c>nf:room:init</c>: <c>unity/&lt;package version&gt;</c>.</summary>
        public const string Sdk = "unity/2.0.0";

        readonly int[] kind = new int[1];

        protected WebGLTransport()
        {
#if UNITY_WEBGL && !UNITY_EDITOR
            if (NFMP_Init(Sdk) == 0) throw new InvalidOperationException("this document has no room (no __nfRoom)");
#else
            throw new PlatformNotSupportedException("the .jslib transport runs only in a WebGL build; use EditorTransport");
#endif
        }

        public int Poll(byte[] buffer, out NetInbound kind)
        {
#if UNITY_WEBGL && !UNITY_EDITOR
            int n = NFMP_Poll(buffer, buffer.Length, this.kind);
            kind = (NetInbound)this.kind[0];
            return n;
#else
            kind = NetInbound.None;
            return 0;
#endif
        }

        public bool Send(byte[] buffer, int offset, int count)
        {
            if (offset < 0 || count < 0 || offset > buffer.Length - count) throw new ArgumentOutOfRangeException(nameof(count));
#if UNITY_WEBGL && !UNITY_EDITOR
            return NFMP_Send(buffer, offset, count) != 0;
#else
            return false;
#endif
        }

        public bool SendText(byte[] utf8, int offset, int count)
        {
            if (offset < 0 || count < 0 || offset > utf8.Length - count) throw new ArgumentOutOfRangeException(nameof(count));
#if UNITY_WEBGL && !UNITY_EDITOR
            return NFMP_SendText(utf8, offset, count) != 0;
#else
            return false;
#endif
        }

        public double NowMs
        {
            get
            {
#if UNITY_WEBGL && !UNITY_EDITOR
                return NFMP_Now();
#else
                return 0;
#endif
            }
        }

        public bool Visible
        {
            get
            {
#if UNITY_WEBGL && !UNITY_EDITOR
                return NFMP_Visibility() != 0;
#else
                return true;
#endif
            }
        }

        public void Shutdown()
        {
#if UNITY_WEBGL && !UNITY_EDITOR
            NFMP_Shutdown();
#endif
        }

        /// <summary>
        /// Starts a write of <paramref name="text"/> to the frame's clipboard: its id for <see cref="CopyState"/>, or 0
        /// when the frame has none (the page then copies). The <c>.jslib</c> copies again on the player's next
        /// <c>pointerup</c> within 10 s if this write was refused: Unity handles a click a frame after it, outside the
        /// gesture.
        /// </summary>
        public static int Copy(string text)
        {
#if UNITY_WEBGL && !UNITY_EDITOR
            return NFMP_Copy(text);
#else
            return 0;
#endif
        }

        /// <summary>A write's state: 0 waiting, 1 written, -1 refused.</summary>
        public static int CopyState(int id)
        {
#if UNITY_WEBGL && !UNITY_EDITOR
            return NFMP_CopyState(id);
#else
            return -1;
#endif
        }

        /// <summary>Tells the page the game has shown its first screen (<c>nimble-loaded</c>), once.</summary>
        public static void Loaded()
        {
#if UNITY_WEBGL && !UNITY_EDITOR
            NFMP_Loaded();
#endif
        }

#if UNITY_WEBGL && !UNITY_EDITOR
        [DllImport("__Internal")] static extern int NFMP_Init(string sdk);
        [DllImport("__Internal")] static extern int NFMP_Send(byte[] buffer, int offset, int count);
        [DllImport("__Internal")] static extern int NFMP_SendText(byte[] buffer, int offset, int count);
        [DllImport("__Internal")] static extern int NFMP_Poll(byte[] buffer, int length, int[] kind);
        [DllImport("__Internal")] static extern double NFMP_Now();
        [DllImport("__Internal")] static extern int NFMP_Visibility();
        [DllImport("__Internal")] static extern void NFMP_Shutdown();
        [DllImport("__Internal")] static extern int NFMP_Copy(string text);
        [DllImport("__Internal")] static extern int NFMP_CopyState(int id);
        [DllImport("__Internal")] static extern void NFMP_Loaded();
#endif
    }

    /// <summary>The page's port: the page owns the room socket; frames and control messages go over the port.</summary>
    public sealed class BridgeTransport : WebGLTransport
    {
    }
}
