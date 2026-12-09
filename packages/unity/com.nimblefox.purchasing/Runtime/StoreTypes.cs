using System;

namespace NimbleFox.Purchasing
{
    /// <summary>How a product is kept, as in Unity IAP.</summary>
    public enum ProductType
    {
        /// <summary>Used up once the game uses it, such as a health potion, and bought again and again.</summary>
        Consumable,

        /// <summary>Kept, such as a hat: bought once, and the player's on every device.</summary>
        NonConsumable,
    }

    /// <summary>Why a purchase didn't happen, named as in Unity IAP where the meaning is the same.</summary>
    public enum PurchaseFailureReason
    {
        /// <summary>The player closed Nimble Fox's dialog without buying.</summary>
        UserCancelled,

        /// <summary>
        /// The game doesn't play in Nimble Fox's player inside a Nimble Fox page, or the page didn't answer.
        /// </summary>
        PurchasingUnavailable,

        /// <summary>The store doesn't sell that product now.</summary>
        ProductUnavailable,

        /// <summary>
        /// Another purchase is still open, as purchases go one at a time, or too many of the game's requests are
        /// waiting for Nimble Fox's page.
        /// </summary>
        ExistingPurchasePending,

        /// <summary>The player owns that non-consumable already.</summary>
        AlreadyOwned,

        /// <summary>Anything else.</summary>
        Unknown,
    }

    /// <summary>A product on sale, as Nimble Fox's store lists it.</summary>
    [Serializable]
    public class Product
    {
        /// <summary>The product's key, which names it in purchases.</summary>
        public string id;

        /// <summary>What players see.</summary>
        public string title;

        /// <summary>What it gives, or empty.</summary>
        public string description;

        /// <summary>"consumable" or "nonConsumable", which <see cref="Type"/> reads.</summary>
        public string type;

        /// <summary>
        /// The price with VAT in the currency's smallest unit, such as cents; for an item priced in coins, what
        /// those coins are worth.
        /// </summary>
        public int amount;

        /// <summary>The price's currency, such as "eur".</summary>
        public string currency;

        /// <summary>The price as players see it, such as "€1.00", or "120 gems (€1.20)" for an item priced in coins.</summary>
        public string price;

        /// <summary>
        /// The price in the game's coins, such as 120, or 0 for a product priced in euros. Nimble Fox's window
        /// spends them when the player buys it; amount and currency are then what they're worth.
        /// </summary>
        public int coins;

        /// <summary>Whether the product is used up or kept.</summary>
        public ProductType Type => type == "nonConsumable" ? ProductType.NonConsumable : ProductType.Consumable;
    }

    /// <summary>
    /// A purchase for the game to give the player, from <see cref="NimbleFoxStore.OnPurchasePending"/>, then confirm
    /// with <see cref="NimbleFoxStore.ConfirmPurchase"/>.
    /// </summary>
    [Serializable]
    public class PendingOrder
    {
        /// <summary>
        /// The order's ID, the same each time the purchase comes, as after a crash before it was confirmed: give
        /// each order once.
        /// </summary>
        public string orderId;

        /// <summary>The product's key.</summary>
        public string productId;

        /// <summary>"consumable" or "nonConsumable".</summary>
        public string type;
    }
}
