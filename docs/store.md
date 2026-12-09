# In-game purchases

**Preview.** Nimble Fox sets up the store for a game on request: contact Nimble Fox through
[nimblefox.ai](https://nimblefox.ai). Anywhere the store isn't set up, `store.available` is false and every call is
refused with `unavailable`.

Nimble Fox sells your game's items in its own window, outside the game. Your game never takes payments itself: it
lists the items, opens Nimble Fox's window when the player presses a buy button, and gives each item when its order
arrives.

## Declare the items

A build declares what it sells in `nimblefox-store.json`: next to `index.html` in an HTML5 build, or in
`Assets/StreamingAssets/` in a Unity project. It is UTF-8 JSON of at most 64 KiB.

```json
{
  "products": [
    { "key": "golden_hat", "title": "Golden hat", "type": "nonConsumable", "eur": "2.00", "description": "A golden hat your fox wears in every level." },
    { "key": "potion", "title": "Health potion", "type": "consumable", "eur": "1.00", "description": "Fills your health bar once." }
  ]
}
```

Each item in `products` has:

- `key`: what the game buys and recognises it by. Lowercase letters, digits, dots, hyphens and underscores,
  starting with a letter or a digit, at most 64 characters, never `game` or `coins`. A key never changes.
- `title`, 1 to 60 characters, and `description`, 1 to 200, saying exactly what the item gives, each on one line.
- `type`: `consumable` (used up once the game gives it) or `nonConsumable` (kept, on every device the player signs
  in on).
- `eur`: the price in euros with VAT, as text, from `"1.00"` to `"50.00"`. A game with coins of its own may price
  items in `coins` instead (see the [Unity package's README](../packages/unity/com.nimblefox.purchasing/README.md#coins)).

At most 50 items, each key once. Items go on sale when the game's owner publishes a version that has them. To stop
selling an item, leave it out of the file; its key is never reused.

## Use the store

```ts
import { store, type Purchase } from "@nimblefox/sdk/store";

async function give(purchase: Purchase) {
  grantItem(purchase.product); // your game's own code: give it and save that you did
  if (!purchase.confirmed) await store.confirm(purchase.order);
}

if (store.available) {
  store.onPurchase((purchase) => void give(purchase));
  for (const owned of await store.purchases()) await give(owned); // paid while the game wasn't running, and kept items

  const { products } = await store.products();
  for (const item of products) addShopButton(item.title, item.price.text, () => store.buy(item.key));
} else {
  hideShop();
}
```

- `store.available` is true on a Nimble Fox game page that answers the store, false anywhere else.
- `store.products()` resolves `{canBuy, products, coins?}`. Each product is `{key, title, description?, type,
  price}`, and `price.text` is ready to show, such as "€1.00".
- `store.buy(key)` opens Nimble Fox's purchase window. Call it from the player's tap or click. It resolves
  `{status}`: `paid`, `waiting` or `cancelled`.
- `store.onPurchase(listener)` hears each purchase as it happens, and returns a function that stops listening. It is
  how a purchase reaches the game.
- `store.purchases()` lists orders paid while the game wasn't running, and the kept items the player owns. Call it
  when the game starts. A kept item comes back already confirmed: give it again without confirming.
- `store.confirm(order)` tells Nimble Fox the game gave an order's item. Confirm each new order once. An order not
  confirmed comes again the next time the game starts, so give each order only once.
- `store.onCoins(listener)` hears the player's coins change, in a game with coins of its own.

Keep each buy button pressable whatever `canBuy` says. `canBuy` is false for a player who can't buy right now, such as
a visitor who isn't signed in, and Nimble Fox's window tells them why.

## Errors

A refused call rejects with an `Error` whose `code` is one of `unavailable`, `bad_request`, `busy`,
`unknown_product`, `already_owned`, `not_found` or `failed`. See [Errors](errors.md#in-game-purchases).

## Rules for a shop

- Each item does exactly what its description says. Nothing random, such as a mystery box, and nothing of another
  company's, such as a brand or a character.
- Show only the items the store lists, with their price text. Hide the shop when nothing is listed.
- No countdowns, "only today", discounts, "was" prices, pop-ups, repeated asks or "ask your parents".
- Never show a payment form, an outside store or an ad network of your own.

## Unity

Unity WebGL games use the [`com.nimblefox.purchasing`](../packages/unity/com.nimblefox.purchasing/README.md) package,
whose names follow Unity IAP's.
