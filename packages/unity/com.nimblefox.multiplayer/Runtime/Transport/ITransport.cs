namespace NimbleFox.Multiplayer
{
    /// <summary>What <see cref="ITransport.Poll"/> handed out.</summary>
    public enum NetInbound
    {
        /// <summary>Nothing waiting, or the buffer was too small (Poll returned −needed).</summary>
        None = 0,
        /// <summary>One encoded down frame, header included.</summary>
        Frame = 1,
        /// <summary>One control message: the UTF-8 of its JSON object.</summary>
        Text = 2,
        /// <summary>The inbound queue overflowed while the tab was hidden and was dropped: ask for the current state.</summary>
        Resync = 3,
    }

    /// <summary>
    /// The room connection as the pump sees it, one implementation per platform: the <c>.jslib</c>'s
    /// surface in WebGL (<see cref="BridgeTransport"/>), a WebSocket in the Editor and
    /// standalone builds (<see cref="EditorTransport"/>), and <see cref="LoopbackTransport"/> for tests. Delivery is
    /// pulled: nothing calls into C#.
    /// </summary>
    public interface ITransport
    {
        /// <summary>
        /// Copies the next inbound message into <paramref name="buffer"/> from index 0 and returns its length, with
        /// <paramref name="kind"/> <see cref="NetInbound.Frame"/> or <see cref="NetInbound.Text"/>; returns 0 with
        /// <see cref="NetInbound.Resync"/> once after the hidden-tab queue overflowed; 0 with
        /// <see cref="NetInbound.None"/> when nothing is waiting; and −(the length needed) with
        /// <see cref="NetInbound.None"/>, consuming nothing, when the buffer is too small. One message per call.
        /// </summary>
        int Poll(byte[] buffer, out NetInbound kind);

        /// <summary>Sends one encoded up frame; false when it can't be sent now. Never keeps <paramref name="buffer"/>.</summary>
        bool Send(byte[] buffer, int offset, int count);

        /// <summary>Sends one control message, the UTF-8 of one JSON object; false when it can't be sent now.</summary>
        bool SendText(byte[] utf8, int offset, int count);

        /// <summary>The transport's clock in milliseconds (<c>performance.now()</c> in WebGL).</summary>
        double NowMs { get; }

        /// <summary>False while the page is hidden (a background tab).</summary>
        bool Visible { get; }

        void Shutdown();
    }
}
