using UnityEngine;

namespace NimbleFox.Purchasing
{
    /// <summary>
    /// The store's own GameObject, NimbleFoxStore, which <see cref="NimbleFoxStore"/> makes when first used and keeps
    /// across scenes. Nimble Fox's player hands it the page's answers and purchases through SendMessage, and it reads
    /// the answers made in the game itself, such as the Editor's test store's, a frame later.
    /// </summary>
    [AddComponentMenu("")]
    [DisallowMultipleComponent]
    public sealed class NimbleFoxStoreReceiver : MonoBehaviour
    {
        /// <summary>A message from Nimble Fox's player, as JSON text: the package's own, not for games to call.</summary>
        public void OnStoreMessage(string json) => NimbleFoxStore.Receive(json);

        void Update() => NimbleFoxStore.ReadLater();
    }
}
