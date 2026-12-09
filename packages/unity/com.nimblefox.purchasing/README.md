# Nimble Fox Purchasing for Unity

In-game purchases for a Unity WebGL game played on [Nimble Fox](https://nimblefox.ai). The game sells its products
through Nimble Fox's store: Nimble Fox's own window, outside the game, asks the player, and the payment page opens
in a new tab while the game keeps running. Names follow Unity IAP 5's where the meaning is the same.

The package declares Unity 6000.0 and has been tested only with Unity 6000.4.

**Preview.** Nimble Fox sets up the store for a game on request: contact Nimble Fox through
[nimblefox.ai](https://nimblefox.ai). Anywhere the store isn't set up, `NimbleFoxStore.IsAvailable` is false and
purchases fail with `PurchasingUnavailable`.

A product is a **consumable**, used up once the game uses it, such as a health potion, or a **non-consumable**,
kept, such as a hat. A game declares the items it sells, and any coins of its own, in `nimblefox-store.json`
([declaring items](#declaring-items)). They go on sale when the game's owner publishes a version that has the file.
A product's key never changes.

## Install

In **Window → Package Manager**, choose **+ → Add package from git URL** and enter:

```
https://github.com/nimble-fox-ai/nimblefox-sdk.git?path=packages/unity/com.nimblefox.purchasing#v2.0.0
```

Or add it to `Packages/manifest.json`:

```json
{
  "dependencies": {
    "com.nimblefox.purchasing": "https://github.com/nimble-fox-ai/nimblefox-sdk.git?path=packages/unity/com.nimblefox.purchasing#v2.0.0"
  }
}
```

An assembly definition that uses the package references `NimbleFox.Purchasing`.

## Use

```csharp
using System.Collections.Generic;
using NimbleFox.Purchasing;
using UnityEngine;

public sealed class Shop : MonoBehaviour
{
    void Start()
    {
        NimbleFoxStore.OnProductsFetched += products => ShowShop(products);
        NimbleFoxStore.OnPurchasePending += Give;
        NimbleFoxStore.OnPurchaseFailed += (product, reason) => ShowMessage(reason.ToString());
        NimbleFoxStore.OnPurchaseDeferred += product =>
            ShowMessage("Your purchase isn't finished yet. What you bought comes here once it's paid.");
        if (NimbleFoxStore.IsAvailable)
            NimbleFoxStore.Connect();
    }

    void Give(PendingOrder order)
    {
        if (PlayerPrefs.GetInt("given." + order.orderId, 0) == 0)
        {
            // Give what order.productId gives, then keep that it was given.
            PlayerPrefs.SetInt("given." + order.orderId, 1);
            PlayerPrefs.Save();
        }
        NimbleFoxStore.ConfirmPurchase(order);
    }

    void ShowShop(IReadOnlyList<Product> products) { /* your shop UI */ }
    void ShowMessage(string text) { /* your message UI */ }
}
```

- `Connect()` fetches the products, then gives each purchase not yet confirmed to `OnPurchasePending`. Subscribe
  first.
- `PurchaseProduct(key)` shows Nimble Fox's window, one purchase at a time. A payment comes to
  `OnPurchasePending`. `OnPurchaseDeferred` says the window closed before the purchase came, which may still come:
  its payment page is open, or its payment is being confirmed. `OnPurchaseFailed` gives the reason otherwise. After
  `UserCancelled`, buy again only when the player asks, never in a loop: for 5 seconds after the player closes the
  window without buying, a purchase fails with `UserCancelled` without the window showing.
- Keep each buy button, and the coins' button, pressable whatever `CanBuy` says. `CanBuy` is false for a player who
  can't buy there now, such as a visitor who isn't signed in, and Nimble Fox's window tells them why, such as "Sign
  in to buy". Never disable the shop or call it unavailable because of `CanBuy`; you may show a note.
- `OnPurchasePending` is the only way a purchase reaches the game. Give it, save, then call `ConfirmPurchase`. A
  purchase not confirmed, as after a closed tab, comes again the next time the game starts, so give each order ID
  only once and confirm it again. Confirmations go to Nimble Fox one at a time, in order, so the game may confirm
  every pending purchase at once. `OnPurchaseConfirmed` follows each confirmation.
- `IsOwned(key)` says whether the player owns a non-consumable, on any device. Read it from there, never from the
  game's saves, which players can change. `FetchPurchases()`, as a "Restore purchases" button does, reads the
  purchases again.
- A product key the game doesn't know, as one added for a newer version, is best left unconfirmed.
- `Product.price` is the price as players see it, such as "€1.00", or "120 gems (€1.20)" for an item priced in coins.
  In a Unity 6000.4 web build, Unity's built-in `LegacyRuntime.ttf` drew "€1.00" as "1.00", with no euro sign: use a
  font that draws it, or build the text from `coins`, `amount` and `currency`, such as "1.00 EUR" or "120 gems (1.20
  EUR)" ([coins](#coins)).

`PurchaseFailureReason` is `UserCancelled`, `PurchasingUnavailable`, `ProductUnavailable`,
`ExistingPurchasePending`, `AlreadyOwned` or `Unknown`.

## Declaring items

A game declares what it sells in `nimblefox-store.json`, UTF-8 JSON of at most 64 KiB: in a Unity project at
`Assets/StreamingAssets/nimblefox-store.json`, which Unity copies into the build's `StreamingAssets`, and in an
HTML5 game next to its `index.html`.

```json
{"coins": {"one": "gem", "many": "gems", "cents": 1},
 "products": [
  {"key": "golden_hat", "title": "Golden hat", "type": "nonConsumable", "coins": 120,
   "description": "A golden hat your fox wears in every level."},
  {"key": "potion", "title": "Health potion", "type": "consumable", "coins": 30,
   "description": "Fills your health bar once."},
  {"key": "desert", "title": "Desert levels", "type": "nonConsumable", "eur": "2.00",
   "description": "Five desert levels to play."}]}
```

One gem is €0.01, so the hat costs 120 gems (€1.20) and the potion 30 gems (€0.30), and the desert levels are bought
with a card.

Each item in `products` has:

- `key`, what the game buys and recognises it by: lowercase letters, digits, dots, hyphens and underscores, starting
  with a letter or a digit, at most 64 characters, never `game` or `coins`.
- `title`, 1 to 60 characters, and `description`, 1 to 200, saying exactly what it gives, each on one line.
- `type`, `consumable` or `nonConsumable`.
- Its price: `eur`, euros with VAT as text, such as "2.00", from "1.00" to "50.00"; or, in a game with coins,
  `coins`, a whole number of them worth €0.10 to €50.00. Never both.

At most 50 items, each key once; other fields are ignored. A file over 64 KiB, that isn't JSON, has no `products`
list, more than 50 items or a key twice sells nothing; an item that breaks a rule isn't sold, and the Publish dialog
on the game's page says why.

- **On sale when published.** Items go on sale when the game's owner publishes a version that has them. Making a
  version or uploading a build changes nothing on sale.
- **Keys and types never change.** To stop an item, leave it out of the file; never delete the file, which stops
  them all. A stopped item keeps its key, which counts toward the 50 and never comes back for something else. An
  item whose type would change after someone ordered it, or a kept item whose words would change once someone has
  bought it, stops instead: give something different a new key. A kept item keeps working in every later version.
- **What an item may be.** One fixed thing, exactly what its description says: never coins or another currency,
  nothing random, such as a mystery box, nothing of another company's, such as a brand or a character, and its words
  promise nothing else, such as a refund, a prize or something later. The game's shop shows only items the store
  lists, with their price text, hides itself when nothing is listed, and buys only when the player presses a buy
  button: no countdowns, discounts, "was" prices, pop-ups, repeated asks or "ask your parents", and no purchase
  dialog or card form of its own.
- **In the Editor,** Play mode's test store sells what the file declares while `NimbleFoxStore.TestProducts` is
  empty, and warns in the Console of each problem Nimble Fox would find. Unity's `JsonUtility` reads some files that
  Nimble Fox refuses, such as a price written as a number rather than as text: the Publish dialog lists every
  problem Nimble Fox finds.

## Coins

A game with `coins` in its file sells coins of its own, such as gems, in Nimble Fox's window, and its items priced in
coins are bought in another, so that players buy and spend exactly what they choose, with the price in euros beside
it. Nimble Fox keeps each player's coins, on every device; the game only shows them.

- `coins` in the file: `one` and `many`, the names for one coin and for more, each 1 to 20 characters on one line,
  never real money's (€, $, £, euro, cent, dollar, pound) nor Nimble Fox's; and `cents`, one coin's price in whole
  euro cents, 1 to 100. One kind of coins per game, which count only with at least one item priced in them, and only
  in a game that isn't itself on sale.
- `packs` in `coins`, if any: at most 6, such as
  `"packs": [{"coins": 500, "eur": "4.50"}, {"coins": 1200, "eur": "9.99"}]`, each a whole number of coins that no
  other pack has, and its price, `eur`, written as an item's, from "1.00" to "50.00", for coins worth, at one coin's
  price, from its price to twice it. Nimble Fox's coin window offers them beside any number. A pack that breaks a
  rule isn't offered, and none is when `packs` lists more than 6. Play mode's test store doesn't read packs.
- `NimbleFoxStore.PurchaseProduct("coins")` opens Nimble Fox's coin window, where the player chooses how many, or one
  of the file's packs, and pays. Open it from one plain button named for the coins, such as "Get gems". The coins
  come to `OnCoinsChanged`; otherwise `OnPurchaseDeferred` or `OnPurchaseFailed` say how the window ended, as for an
  item, with "coins" as the product.
- An item priced in coins is bought like any other, with `PurchaseProduct(key)`: Nimble Fox's window spends the
  coins, or says how many more the player needs, and the item then comes to `OnPurchasePending`.
- `Coins` is the player's coins in this game, 0 for a visitor; `HasCoins` whether the game has coins, even while
  their sale is stopped; `OnCoinsChanged` gives each new number. `Product.coins` is an item's price in coins, 0 for
  one priced in euros; its `amount` (in cents) and `currency` are then what those coins are worth, and `price` gives
  both.
- Show the player's coins only as Nimble Fox gives them, and every price in coins with its euros beside it. The game
  never gives, earns, takes, converts or sells coins itself, and keeps no count of its own: no packs or bonus coins
  of its own, no packs shown anywhere in the game (those in `nimblefox-store.json` are offered in Nimble Fox's coin
  window alone), no free or daily coins, no "best value" and no other money that buys things. A score or experience
  that buys nothing is fine. Nimble Fox decides every spend.
- In the Editor, `PurchaseProduct("coins")` gives the coins of the least payment, €1.00's worth, for nothing, and
  spends take them; a spend they don't cover fails with `UserCancelled`.

```csharp
using System.Globalization;
using NimbleFox.Purchasing;
using UnityEngine;
using UnityEngine.UI;

public sealed class Gems : MonoBehaviour
{
    public Text gemsLabel;

    void Start()
    {
        NimbleFoxStore.OnCoinsChanged += coins => gemsLabel.text = "Gems: " + coins;
        // ... the events of Use above, then Connect().
    }

    // "Get gems" opens Nimble Fox's window.
    public void GetGems() => NimbleFoxStore.PurchaseProduct("coins");

    // "120 gems (1.20 EUR)" or "2.00 EUR", from the numbers, for a font without "€".
    static string PriceText(Product product)
    {
        string euros = (product.amount / 100m).ToString("0.00", CultureInfo.InvariantCulture) + " " +
            product.currency.ToUpperInvariant();
        return product.coins > 0 ? product.coins + (product.coins == 1 ? " gem" : " gems") + " (" + euros + ")" : euros;
    }
}
```

## Elsewhere

- In the Editor, Play mode has a test store, never in builds: it sells what
  `Assets/StreamingAssets/nimblefox-store.json` declares, or `NimbleFoxStore.TestProducts` once a game sets it, and
  approves every purchase at once, for nothing. Set `TestProducts` only for a game without the file, inside
  `#if UNITY_EDITOR`, with the keys, types and prices its products have on Nimble Fox; it then sells those alone,
  with no coins.
- A build played anywhere but inside a Nimble Fox page has `IsAvailable` false, and its purchases fail with
  `PurchasingUnavailable`.

## How it works

The package makes a GameObject of its own, `NimbleFoxStore`, kept across scenes.
`Runtime/Plugins/WebGL/NimbleFoxStore.jslib` hands JSON text between the C# and `window.nimbleFox.store`, which
Nimble Fox's player gives the game, and the player sends the answers, and the player's coins as they change, back to
that GameObject. The protocol is the player's, so its fixes need no new build of the game. An HTML5 game uses the same
store through `@nimblefox/sdk/store`
([In-game purchases](https://github.com/nimble-fox-ai/nimblefox-sdk/blob/main/docs/store.md)).

## License

MIT, © Nimble Fox Oy.
