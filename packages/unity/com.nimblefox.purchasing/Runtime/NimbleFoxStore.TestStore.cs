#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using UnityEngine;

namespace NimbleFox.Purchasing
{
    // The Editor's test store, never in a build: it answers as Nimble Fox's page would, in the same JSON, which the
    // receiver reads a frame later, so the Editor runs the same code as a build in Nimble Fox's player. It sells what
    // the game's nimblefox-store.json declares (NimbleFoxStore.StoreFile.cs), or TestProducts once a game sets them.
    public static partial class NimbleFoxStore
    {
        /// <summary>
        /// The Editor test store's products, for a game whose products Nimble Fox set up, without
        /// nimblefox-store.json. While it is empty, as it is unless a game sets it, the test store sells what
        /// Assets/StreamingAssets/nimblefox-store.json declares, coins included; once set it sells these alone, with
        /// no coins. Either way it approves every purchase at once, for nothing, until Play mode ends. Builds don't
        /// have it, so set it inside <c>#if UNITY_EDITOR</c>, with the keys, types and prices the game's products
        /// have on Nimble Fox.
        /// </summary>
        public static IReadOnlyList<Product> TestProducts { get; set; } = Array.Empty<Product>();

        // The test store's purchases in this Play mode.
        static readonly List<StorePurchase> testPurchases = new List<StorePurchase>();
        // The test store's coins in this Play mode.
        static int testCoins;
        // What nimblefox-store.json declares, read once per Play mode.
        static TestStock fileStock;

        // What the test store sells now: TestProducts once a game sets them, with no coins; otherwise
        // nimblefox-store.json's items and coins.
        static TestStock Stock()
        {
            if (TestProducts != null && TestProducts.Count > 0)
                return StockOf(TestProducts);
            return fileStock ??= ReadStoreFile(Path.Combine(Application.streamingAssetsPath, StoreFileName));
        }

        static TestStock StockOf(IReadOnlyList<Product> listed)
        {
            var stock = new TestStock();
            foreach (Product product in listed)
            {
                if (product == null || string.IsNullOrEmpty(product.id))
                    continue;
                stock.items.Add(new TestItem
                {
                    key = product.id,
                    title = product.title,
                    description = product.description,
                    type = product.Type == ProductType.NonConsumable ? NonConsumable : "consumable",
                    cents = product.amount,
                    currency = product.currency,
                    coins = product.coins,
                    text = product.price,
                });
            }
            return stock;
        }

        static void AnswerInEditor(StoreRequest request)
        {
            switch (request.op)
            {
                case "products":
                    ListInEditor(request);
                    break;
                case "purchases":
                    // Non-consumables, confirmed or not, and consumables not yet confirmed.
                    StorePurchase[] counting = testPurchases.FindAll(each => each.type == NonConsumable || !each.confirmed).ToArray();
                    Answer(request.id, new StoreResult { purchases = counting });
                    break;
                case "buy":
                    BuyInEditor(request);
                    break;
                case "confirm":
                    StorePurchase bought = testPurchases.Find(each => each.order == request.order);
                    if (bought == null)
                    {
                        later.Enqueue(Refusal(request.id, "not_found"));
                        break;
                    }
                    bought.confirmed = true;
                    Answer(request.id, new StoreResult());
                    break;
                default:
                    later.Enqueue(Refusal(request.id, "bad_request"));
                    break;
            }
        }

        static void ListInEditor(StoreRequest request)
        {
            TestStock stock = Stock();
            var listed = new List<StoreProduct>();
            foreach (TestItem item in stock.items)
            {
                listed.Add(new StoreProduct
                {
                    key = item.key,
                    title = item.title,
                    description = item.description,
                    type = item.type,
                    price = new StorePrice { amount = item.cents, currency = item.currency, text = item.text, coins = item.coins },
                });
            }
            Answer(request.id, new StoreResult
            {
                canBuy = true,
                products = listed.ToArray(),
                coins = testCoins,
                hasCoins = stock.coins != null,
            });
        }

        static void BuyInEditor(StoreRequest request)
        {
            TestStock stock = Stock();
            if (request.product == CoinsKey)
            {
                BuyCoinsInEditor(request, stock);
                return;
            }
            TestItem item = stock.Find(request.product);
            if (item == null)
            {
                later.Enqueue(Refusal(request.id, "unknown_product"));
                return;
            }
            if (item.type == NonConsumable && testPurchases.Exists(each => each.product == item.key))
            {
                later.Enqueue(Refusal(request.id, "already_owned"));
                return;
            }
            // An item priced in coins spends them, as Nimble Fox's window would; with TestProducts there are no coins,
            // and every purchase is approved for nothing, as in 0.1.0.
            bool spends = item.coins > 0 && stock.coins != null;
            if (spends && testCoins < item.coins)
            {
                Debug.Log("Nimble Fox store: " + item.title + " costs " + stock.coins.Count(item.coins) + ", and the player " +
                    "has " + stock.coins.Count(testCoins) + ". Nimble Fox's window says how many more they need and keeps " +
                    "Buy off, so the purchase fails with UserCancelled once the player closes it; for 5 seconds after, " +
                    "Nimble Fox cancels the game's purchases without the window.");
                Answer(request.id, new StoreResult { status = "cancelled" });
                return;
            }
            if (spends)
                testCoins -= item.coins;
            var purchase = new StorePurchase { order = "test-" + Guid.NewGuid().ToString("N"), product = item.key, type = item.type };
            testPurchases.Add(purchase);
            Answer(request.id, new StoreResult { status = "paid" });
            // As the page tells each purchase, and each change of the player's coins, as they happen.
            later.Enqueue(JsonUtility.ToJson(new StoreMessage { push = "purchase", purchase = purchase }));
            if (spends)
                later.Enqueue(JsonUtility.ToJson(new StoreMessage { push = "coins", coins = testCoins }));
        }

        // What PurchaseProduct("coins") gets in Play mode: the coins of the least payment Nimble Fox's window starts
        // at, €1.00's worth (salePriceMinimumCents), at once, for nothing.
        static void BuyCoinsInEditor(StoreRequest request, TestStock stock)
        {
            if (stock.coins == null)
            {
                later.Enqueue(Refusal(request.id, "unknown_product"));
                return;
            }
            int bought = (ItemPriceMinimumCents + stock.coins.cents - 1) / stock.coins.cents;
            testCoins += bought;
            Debug.Log("Nimble Fox store: the Editor's test store gave " + stock.coins.Count(bought) + " for nothing, what " +
                "Nimble Fox's window offers first, a " + EuroText(bought * stock.coins.cents) + " payment. On Nimble Fox " +
                "the player chooses how many in Nimble Fox's window and pays on Stripe's page.");
            Answer(request.id, new StoreResult { status = "paid" });
            later.Enqueue(JsonUtility.ToJson(new StoreMessage { push = "coins", coins = testCoins }));
        }

        static void Answer(int id, StoreResult result) =>
            later.Enqueue(JsonUtility.ToJson(new StoreMessage { id = id, ok = true, result = result }));
    }
}
#endif
