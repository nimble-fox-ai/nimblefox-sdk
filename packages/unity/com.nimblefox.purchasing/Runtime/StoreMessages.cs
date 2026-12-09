using System;

namespace NimbleFox.Purchasing
{
    // The JSON between the package and Nimble Fox's player, window.nimbleFox.store.unity, which only
    // they speak. JsonUtility reads and writes it, so each shape is a
    // [Serializable] class with public fields, and no message is an array. A field a message leaves out reads as
    // 0, false or null, so a page that knows nothing of coins reads as a game without them.
    // - A request: {id, op, product, order}, op being "products", "purchases", "buy" or "confirm".
    // - Its answer: {id, ok: true, result} or {id, ok: false, error: {code}}, result being
    //   {canBuy, products, coins, hasCoins}, {purchases}, {status} or {}.
    // - A product's price: {amount, currency, text, coins}, coins being 0 for one priced in euros.
    // - A purchase as it happens: {push: "purchase", purchase}; the player's coins as they change:
    //   {push: "coins", coins}.
    // In a build only JsonUtility fills these fields, which the compiler can't see.
#pragma warning disable 0649
    [Serializable]
    sealed class StoreRequest
    {
        public int id;
        public string op;
        public string product;
        public string order;
    }

    [Serializable]
    sealed class StoreMessage
    {
        public int id;
        public bool ok;
        public StoreResult result;
        public StoreFailure error;
        public string push;
        public StorePurchase purchase;
        public int coins;
    }

    [Serializable]
    sealed class StoreResult
    {
        public bool canBuy;
        public StoreProduct[] products;
        public StorePurchase[] purchases;
        public string status;
        public int coins;
        public bool hasCoins;
    }

    [Serializable]
    sealed class StoreFailure
    {
        public string code;
    }

    [Serializable]
    sealed class StoreProduct
    {
        public string key;
        public string title;
        public string description;
        public string type;
        public StorePrice price;
    }

    [Serializable]
    sealed class StorePrice
    {
        public int amount;
        public string currency;
        public string text;
        public int coins;
    }

    [Serializable]
    sealed class StorePurchase
    {
        public string order;
        public string product;
        public string type;
        public bool confirmed;
    }
#pragma warning restore 0649
}
