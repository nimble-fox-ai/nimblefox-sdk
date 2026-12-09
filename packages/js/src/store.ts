// In-game purchases through Nimble Fox's store. Nimble Fox sells the items in its own window, outside the game; the
// game never takes payments itself. The items are declared in the build's nimblefox-store.json, and the page that
// frames the game provides the store as window.nimbleFox.store. This module is a typed view of it, with a stand-in
// that says the store isn't available wherever no Nimble Fox page provides it.
//
//   import { store } from "@nimblefox/sdk";
//   if (store.available) {
//     store.onPurchase((purchase) => { give(purchase.product); store.confirm(purchase.order); });
//     for (const owned of await store.purchases()) if (!owned.confirmed) { give(owned.product); await store.confirm(owned.order); }
//     const { canBuy, products } = await store.products();
//     buyButton.onclick = () => store.buy("gems_10");
//   }

/** `consumable` is used up once the game gives it; `nonConsumable` is kept, on every device the player signs in on. */
export type ProductType = "consumable" | "nonConsumable";

/** An item's price: `text` is ready to show, as "€1.00" or "120 gems (€1.20)"; `coins` for an item priced in coins. */
export type Price = { amount: string; currency: string; coins?: number; text: string };

/** An item as the store lists it for this player. */
export type Product = { key: string; title: string; description?: string; type: ProductType; price: Price };

/** An order: give its product, then confirm it once. A kept item comes back already confirmed on later starts. */
export type Purchase = { order: string; product: string; type: ProductType; confirmed: boolean };

/** The store's codes: unavailable, bad_request, busy, unknown_product, already_owned, not_found or failed. */
export type StoreErrorCode = "unavailable" | "bad_request" | "busy" | "unknown_product" | "already_owned" | "not_found" | "failed";

/** A refused store call: an Error with the store's `code`. */
export type StoreError = Error & { code: StoreErrorCode };

export type Store = {
  /** True on a Nimble Fox game page that answers the store; false anywhere else, where every call is refused. */
  readonly available: boolean;
  /** The items this version sells, whether this player can buy now, and their coins when the game has its own. */
  products(): Promise<{ canBuy: boolean; products: Product[]; coins?: number }>;
  /** Orders paid while the game wasn't running, and kept items the player owns. Call it when the game starts. */
  purchases(): Promise<Purchase[]>;
  /** Opens Nimble Fox's purchase window for an item. Call it from the player's tap or click. */
  buy(product: string): Promise<{ status: "paid" | "waiting" | "cancelled" }>;
  /** Tells Nimble Fox the game gave an order's item. Confirm each new order once. */
  confirm(order: string): Promise<void>;
  /** Hears each purchase as it happens; returns a function that stops listening. */
  onPurchase(listener: (purchase: Purchase) => void): () => void;
  /** Hears each change of the player's coins, in a game with coins of its own. */
  onCoins(listener: (coins: number) => void): () => void;
};

const refuse = (code: StoreErrorCode) => Promise.reject(Object.assign(new Error(`Nimble Fox store: ${code}`), { code }));

const standIn: Store = Object.freeze({
  available: false,
  products: () => refuse("unavailable"),
  purchases: () => refuse("unavailable"),
  buy: () => refuse("unavailable"),
  confirm: () => refuse("unavailable"),
  onPurchase: () => () => {},
  onCoins: () => () => {},
});

function provided(): Store | undefined {
  const found = (globalThis as { nimbleFox?: { store?: Store } }).nimbleFox?.store;
  return found && typeof found === "object" && typeof found.products === "function" ? found : undefined;
}

/**
 * The store: the page's window.nimbleFox.store, read at each call so it works however early the game imports this
 * module, or a stand-in that refuses every call with `unavailable`.
 */
export const store: Store = Object.freeze({
  get available() {
    return provided()?.available === true;
  },
  products: () => (provided() ?? standIn).products(),
  purchases: () => (provided() ?? standIn).purchases(),
  buy: (product: string) => (provided() ?? standIn).buy(product),
  confirm: (order: string) => (provided() ?? standIn).confirm(order),
  onPurchase: (listener: (purchase: Purchase) => void) => (provided() ?? standIn).onPurchase(listener),
  onCoins: (listener: (coins: number) => void) => (provided() ?? standIn).onCoins(listener),
});
