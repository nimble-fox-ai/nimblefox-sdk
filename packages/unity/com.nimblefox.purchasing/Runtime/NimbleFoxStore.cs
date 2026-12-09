using System;
using System.Collections.Generic;
using UnityEngine;
#if UNITY_WEBGL && !UNITY_EDITOR
using System.Runtime.InteropServices;
#endif

namespace NimbleFox.Purchasing
{
    /// <summary>
    /// In-game purchases through Nimble Fox's store, for a game played on Nimble Fox. Nimble Fox's page, outside the
    /// game, shows its own dialog and takes the payment; each purchase then comes to <see cref="OnPurchasePending"/>,
    /// where the game gives it, saves, then calls <see cref="ConfirmPurchase"/>. A game with coins of its own shows
    /// the player's <see cref="Coins"/>, and <c>PurchaseProduct("coins")</c> opens Nimble Fox's window to buy more.
    /// Names follow Unity IAP 5's where the meaning is the same. Events come on Unity's main thread, never during the
    /// call that caused them.
    /// </summary>
    public static partial class NimbleFoxStore
    {
        // The receiver's GameObject, which the .jslib's SendMessage finds by name.
        const string ReceiverName = "NimbleFoxStore";
        const string NonConsumable = "nonConsumable";
        // What PurchaseProduct buys coins by, never an item's key.
        const string CoinsKey = "coins";

        static bool started;
        static bool available;
        static bool canBuy;
        // The player's coins in this game, and whether it has coins, as Nimble Fox last said. Not "coins": the
        // Editor reader's parameters and locals by that name are the file's coins.
        static int playerCoins;
        static bool hasCoins;
        static int lastRequest;
        // The request of the one purchase open at a time, or 0.
        static int buying;
        // The request of the one confirmation the page is answering, or 0, and those waiting their turn. A game may
        // confirm every pending purchase at once, and the page takes only so many requests at a time.
        static int confirming;
        static readonly Queue<Asked> confirms = new Queue<Asked>();
        static IReadOnlyList<Product> products = Array.Empty<Product>();
        static readonly Dictionary<int, Asked> asked = new Dictionary<int, Asked>();
        // The orders given to OnPurchasePending, each once.
        static readonly HashSet<string> raised = new HashSet<string>();
        // The non-consumables that count, by product key.
        static readonly HashSet<string> owned = new HashSet<string>();
        // Answers made in the game itself, read on the next frame, as the page's also come later.
        static readonly Queue<string> later = new Queue<string>();

        // What a request was for, so that its answer finds it.
        sealed class Asked
        {
            public string op;
            public string product;
            public PendingOrder order;
            public bool connect;
            // A confirmation the page has already answered "busy" once.
            public bool again;
        }

        /// <summary>
        /// Whether the game can sell: in Nimble Fox's player inside a Nimble Fox page, or in the Editor, whose test
        /// store sells what Assets/StreamingAssets/nimblefox-store.json declares, or <c>TestProducts</c> once set. A
        /// build played anywhere else can't, and its purchases fail with
        /// <see cref="PurchaseFailureReason.PurchasingUnavailable"/>.
        /// </summary>
        public static bool IsAvailable
        {
            get
            {
                StartOnce();
                return available;
            }
        }

        /// <summary>
        /// Whether the player can buy now, as the store's last product list said. Keep buy buttons pressable
        /// whatever it says: Nimble Fox's dialog tells a player who can't buy why, such as "Sign in to buy".
        /// </summary>
        public static bool CanBuy => canBuy;

        /// <summary>The products on sale, in the store's order, as last fetched; empty until then.</summary>
        public static IReadOnlyList<Product> Products => products;

        /// <summary>
        /// The player's coins in this game, as Nimble Fox last said: 0 until the products come, for a visitor, and
        /// in a game without coins. Show it as it is: Nimble Fox keeps each player's coins, and the game never
        /// gives, takes or counts coins itself.
        /// </summary>
        public static int Coins => playerCoins;

        /// <summary>
        /// Whether the game has coins of its own, as the store's last product list said, even while their sale is
        /// stopped, so that the shop keeps showing the coins the player can still spend.
        /// </summary>
        public static bool HasCoins => hasCoins;

        /// <summary>The products on sale have come, after <see cref="Connect"/>.</summary>
        public static event Action<IReadOnlyList<Product>> OnProductsFetched;

        /// <summary>The products couldn't be read, with the store's code, such as "unavailable".</summary>
        public static event Action<string> OnProductsFetchFailed;

        /// <summary>
        /// The player's coins changed, with the new number: when the products first come, if the player has some,
        /// and whenever coins are bought, spent, or changed in another tab or on another device.
        /// </summary>
        public static event Action<int> OnCoinsChanged;

        /// <summary>
        /// A purchase to give the player, each order once: give it, save, then call <see cref="ConfirmPurchase"/>.
        /// One not confirmed comes again the next time the game starts, so give each order ID only once.
        /// </summary>
        public static event Action<PendingOrder> OnPurchasePending;

        /// <summary>
        /// Nimble Fox has recorded that the game gave the purchase. It comes with a copy of the order as the game
        /// confirmed it, so tell orders apart by their orderId. A non-consumable stays owned.
        /// </summary>
        public static event Action<PendingOrder> OnPurchaseConfirmed;

        /// <summary>A purchase didn't happen: the product's key, and why.</summary>
        public static event Action<string, PurchaseFailureReason> OnPurchaseFailed;

        /// <summary>
        /// Nimble Fox's dialog closed before the purchase came, with the product's key. The purchase may still come:
        /// its Stripe page is open, or its payment is being confirmed. If it comes, it comes to
        /// <see cref="OnPurchasePending"/>, or, for coins, to <see cref="OnCoinsChanged"/>.
        /// </summary>
        public static event Action<string> OnPurchaseDeferred;

        /// <summary>
        /// Fetches the products, then gives each purchase not yet confirmed to <see cref="OnPurchasePending"/>. Call it
        /// when the game starts, after subscribing to the events.
        /// </summary>
        public static void Connect() => Ask("products", connect: true);

        /// <summary>
        /// Fetches the player's purchases again, as a "Restore purchases" button does: <see cref="IsOwned"/> then
        /// follows them, and each one not yet confirmed that the game hasn't had comes to
        /// <see cref="OnPurchasePending"/>.
        /// </summary>
        public static void FetchPurchases() => Ask("purchases");

        /// <summary>
        /// Shows Nimble Fox's dialog to buy a product, by its key, one purchase at a time. A payment comes to
        /// <see cref="OnPurchasePending"/>; otherwise <see cref="OnPurchaseDeferred"/> or <see cref="OnPurchaseFailed"/>
        /// says how the dialog ended. <c>PurchaseProduct("coins")</c> opens Nimble Fox's coin window instead, where the
        /// player chooses how many coins to buy: they come to <see cref="OnCoinsChanged"/>. An item priced in coins is
        /// bought like any other: Nimble Fox's window spends the coins, or says how many more the player needs.
        /// </summary>
        public static void PurchaseProduct(string productId)
        {
            if (buying != 0)
            {
                later.Enqueue(Refusal(Remember("buy", productId), "busy"));
                return;
            }
            buying = Ask("buy", productId);
        }

        /// <summary>
        /// Tells Nimble Fox that the game has given the player what was bought, and saved it. A consumable's purchase
        /// then stops coming to <see cref="OnPurchasePending"/>; a non-consumable stays owned. Confirmations go to
        /// Nimble Fox one at a time, in the order the game makes them, so a game may confirm every pending purchase at
        /// once. Each confirms the order as it is at this call, so the game may reuse its PendingOrder afterwards.
        /// </summary>
        public static void ConfirmPurchase(PendingOrder order)
        {
            if (order == null)
                throw new ArgumentNullException(nameof(order));
            // A copy: the confirmation may go out several answers later, by when a game that reuses its PendingOrder
            // may have set it to another order, perhaps one it hasn't given yet.
            var copy = new PendingOrder { orderId = order.orderId, productId = order.productId, type = order.type };
            confirms.Enqueue(new Asked { op = "confirm", order = copy });
            ConfirmNext();
        }

        /// <summary>
        /// Whether the player owns a non-consumable, by its key, as the store last said. Read it from here, never from
        /// the game's own saves, which players can change.
        /// </summary>
        public static bool IsOwned(string productId) => productId != null && owned.Contains(productId);

        // The receiver, and whether the store is there, once per Play mode.
        static void StartOnce()
        {
            if (started || !Application.isPlaying)
                return;
            started = true;
            var holder = new GameObject(ReceiverName);
#if UNITY_EDITOR
            // Out of the Hierarchy's way. A build keeps it plain, as SendMessage finds it by name.
            holder.hideFlags = HideFlags.HideInHierarchy;
#endif
            UnityEngine.Object.DontDestroyOnLoad(holder);
            holder.AddComponent<NimbleFoxStoreReceiver>();
#if UNITY_WEBGL && !UNITY_EDITOR
            available = NimbleFoxStoreConnect() == 1;
#elif UNITY_EDITOR
            available = true;
            Debug.Log("Nimble Fox store: in Play mode the Editor's test store sells what " +
                "Assets/StreamingAssets/nimblefox-store.json declares, or NimbleFoxStore.TestProducts once a game sets " +
                "it, and approves every purchase at once, for nothing, coins included. A build asks Nimble Fox.");
#endif
        }

        static int Remember(string op, string product = null, PendingOrder order = null, bool connect = false) =>
            Remember(new Asked { op = op, product = product, order = order, connect = connect });

        static int Remember(Asked request)
        {
            int id = ++lastRequest;
            asked[id] = request;
            return id;
        }

        static int Ask(string op, string product = null, PendingOrder order = null, bool connect = false) =>
            Ask(new Asked { op = op, product = product, order = order, connect = connect });

        static int Ask(Asked request)
        {
            StartOnce();
            int id = Remember(request);
            if (!available)
            {
                later.Enqueue(Refusal(id, "unavailable"));
                return id;
            }
            var sent = new StoreRequest
            {
                id = id,
                op = request.op,
                product = request.product ?? "",
                order = request.order?.orderId ?? "",
            };
#if UNITY_WEBGL && !UNITY_EDITOR
            NimbleFoxStoreSend(JsonUtility.ToJson(sent));
#elif UNITY_EDITOR
            AnswerInEditor(sent);
#endif
            return id;
        }

        // Sends the next confirmation once the page has answered the one before.
        static void ConfirmNext()
        {
            if (confirming == 0 && confirms.Count > 0)
                confirming = Ask(confirms.Dequeue());
        }

        static string Refusal(int id, string code) =>
            JsonUtility.ToJson(new StoreMessage { id = id, ok = false, error = new StoreFailure { code = code } });

        // The answers made in the game itself, a frame after the call that made them. Those they make in turn wait
        // for the next frame.
        internal static void ReadLater()
        {
            for (int count = later.Count; count > 0 && later.Count > 0; count--)
                Receive(later.Dequeue());
        }

        // A message from Nimble Fox's player, or one made here: an answer to a request, a purchase as it happens, or
        // the player's coins as they change.
        internal static void Receive(string json)
        {
            StoreMessage message;
            try
            {
                message = JsonUtility.FromJson<StoreMessage>(json);
            }
            catch (Exception error)
            {
                Debug.LogWarning("Nimble Fox store: a message couldn't be read. " + error.Message);
                return;
            }
            if (message == null)
                return;
            if (message.push == "purchase")
            {
                Pending(message.purchase);
                return;
            }
            if (message.push == "coins")
            {
                CoinsTold(message.coins);
                return;
            }
            // A push this version doesn't know, from a newer page, is left alone. The Editor's own messages carry
            // an empty push, as JsonUtility writes a null string.
            if (!string.IsNullOrEmpty(message.push))
                return;
            if (!asked.TryGetValue(message.id, out Asked request))
                return;
            asked.Remove(message.id);
            StoreResult result = message.result ?? new StoreResult();
            string code = null;
            if (!message.ok)
                code = string.IsNullOrEmpty(message.error?.code) ? "failed" : message.error.code;
            switch (request.op)
            {
                case "products":
                    ProductsAnswered(request, result, code);
                    break;
                case "purchases":
                    PurchasesAnswered(result, code);
                    break;
                case "buy":
                    BuyAnswered(message.id, request, result, code);
                    break;
                case "confirm":
                    ConfirmAnswered(message.id, request, code);
                    break;
            }
        }

        static void ProductsAnswered(Asked request, StoreResult result, string code)
        {
            if (code != null)
            {
                Raise(OnProductsFetchFailed, code);
                return;
            }
            var list = new List<Product>();
            foreach (StoreProduct each in result.products ?? Array.Empty<StoreProduct>())
            {
                if (each != null && !string.IsNullOrEmpty(each.key))
                    list.Add(ToProduct(each));
            }
            products = list.ToArray();
            canBuy = result.canBuy;
            hasCoins = result.hasCoins;
            // Every field first, so that Coins is right inside OnProductsFetched; then the change of coins, so that a
            // shop built there exists before its balance changes.
            int before = playerCoins;
            playerCoins = Math.Max(0, result.coins);
            Raise(OnProductsFetched, products);
            if (playerCoins != before)
                Raise(OnCoinsChanged, playerCoins);
            if (request.connect)
                Ask("purchases");
        }

        static void PurchasesAnswered(StoreResult result, string code)
        {
            if (code != null)
            {
                Debug.LogWarning("Nimble Fox store: the player's purchases couldn't be read (" + code + ").");
                return;
            }
            StorePurchase[] list = result.purchases ?? Array.Empty<StorePurchase>();
            // The list is whole: a non-consumable missing from it no longer counts, as after a refund.
            owned.Clear();
            foreach (StorePurchase each in list)
            {
                if (each != null && each.type == NonConsumable && !string.IsNullOrEmpty(each.product))
                    owned.Add(each.product);
            }
            foreach (StorePurchase each in list)
                Pending(each);
        }

        static void BuyAnswered(int id, Asked request, StoreResult result, string code)
        {
            if (id == buying)
                buying = 0;
            // Paid: an item comes to OnPurchasePending and coins to OnCoinsChanged, as the page tells them.
            if (code != null)
                Raise(OnPurchaseFailed, request.product, Reason(code));
            else if (result.status == "waiting")
                Raise(OnPurchaseDeferred, request.product);
            else if (result.status == "cancelled")
                Raise(OnPurchaseFailed, request.product, PurchaseFailureReason.UserCancelled);
            else if (result.status != "paid")
                Raise(OnPurchaseFailed, request.product, PurchaseFailureReason.Unknown);
        }

        static void ConfirmAnswered(int id, Asked request, string code)
        {
            if (id == confirming)
                confirming = 0;
            if (code == "busy" && !request.again)
            {
                // The page had too many requests waiting: once more, after the confirmations already waiting.
                request.again = true;
                confirms.Enqueue(request);
            }
            else if (code == null)
                Raise(OnPurchaseConfirmed, request.order);
            else
                Debug.LogWarning("Nimble Fox store: order " + request.order.orderId + " wasn't confirmed (" + code +
                    "). It comes to OnPurchasePending again the next time the game starts.");
            ConfirmNext();
        }

        // The player's coins as the page tells them, each change once.
        static void CoinsTold(int value)
        {
            value = Math.Max(0, value);
            if (value == playerCoins)
                return;
            playerCoins = value;
            Raise(OnCoinsChanged, playerCoins);
        }

        // A purchase from the list or as it happens, which can be both: each order goes to OnPurchasePending once,
        // and only once something listens, so that a later FetchPurchases gives it to a game that subscribed since.
        static void Pending(StorePurchase purchase)
        {
            if (purchase == null || string.IsNullOrEmpty(purchase.order) || string.IsNullOrEmpty(purchase.product))
                return;
            if (purchase.type == NonConsumable)
                owned.Add(purchase.product);
            if (purchase.confirmed || raised.Contains(purchase.order) || OnPurchasePending == null)
                return;
            raised.Add(purchase.order);
            Raise(OnPurchasePending, new PendingOrder { orderId = purchase.order, productId = purchase.product, type = purchase.type });
        }

        static Product ToProduct(StoreProduct each)
        {
            StorePrice cost = each.price ?? new StorePrice();
            return new Product
            {
                id = each.key,
                title = each.title ?? "",
                description = each.description ?? "",
                type = each.type == NonConsumable ? NonConsumable : "consumable",
                amount = cost.amount,
                currency = cost.currency ?? "",
                price = cost.text ?? "",
                coins = Math.Max(0, cost.coins),
            };
        }

        static PurchaseFailureReason Reason(string code)
        {
            switch (code)
            {
                case "unavailable":
                    return PurchaseFailureReason.PurchasingUnavailable;
                case "unknown_product":
                    return PurchaseFailureReason.ProductUnavailable;
                case "already_owned":
                    return PurchaseFailureReason.AlreadyOwned;
                case "busy":
                    return PurchaseFailureReason.ExistingPurchasePending;
                default:
                    return PurchaseFailureReason.Unknown;
            }
        }

        // Each listener in turn, so that one that throws doesn't keep the others from hearing.
        static void Raise<T>(Action<T> listeners, T value)
        {
            if (listeners == null)
                return;
            foreach (Action<T> listener in listeners.GetInvocationList())
            {
                try
                {
                    listener(value);
                }
                catch (Exception error)
                {
                    Debug.LogException(error);
                }
            }
        }

        static void Raise<T1, T2>(Action<T1, T2> listeners, T1 first, T2 second)
        {
            if (listeners == null)
                return;
            foreach (Action<T1, T2> listener in listeners.GetInvocationList())
            {
                try
                {
                    listener(first, second);
                }
                catch (Exception error)
                {
                    Debug.LogException(error);
                }
            }
        }

        // Play mode without a domain reload keeps static fields, so each Play starts afresh.
        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void ResetState()
        {
            started = false;
            available = false;
            canBuy = false;
            playerCoins = 0;
            hasCoins = false;
            lastRequest = 0;
            buying = 0;
            confirming = 0;
            confirms.Clear();
            products = Array.Empty<Product>();
            asked.Clear();
            raised.Clear();
            owned.Clear();
            later.Clear();
            OnProductsFetched = null;
            OnProductsFetchFailed = null;
            OnCoinsChanged = null;
            OnPurchasePending = null;
            OnPurchaseConfirmed = null;
            OnPurchaseFailed = null;
            OnPurchaseDeferred = null;
#if UNITY_EDITOR
            testPurchases.Clear();
            testCoins = 0;
            fileStock = null;
            TestProducts = Array.Empty<Product>();
#endif
        }

#if UNITY_WEBGL && !UNITY_EDITOR
        // Runtime/Plugins/WebGL/NimbleFoxStore.jslib.
        [DllImport("__Internal")]
        static extern int NimbleFoxStoreConnect();

        [DllImport("__Internal")]
        static extern void NimbleFoxStoreSend(string json);
#endif
    }
}
