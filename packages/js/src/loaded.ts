// The ready signal: a game on Nimble Fox runs in a sandboxed frame that takes no clicks, keys or focus until the game
// says its first screen can be played. Each signal counts as a play, so it is sent once per document, shared with the
// multiplayer module's mp.loaded() and mp.init().
//
//   import { loaded } from "@nimblefox/sdk";
//   showTitleScreen();
//   loaded();
//
// Add <meta name="nimble-loaded" content="manual"> to the page when the game sends it itself, so Nimble Fox waits for
// it instead of sending it about 3 s after the page loads.

const mark = Symbol.for("nimblefox.loaded");

/** Tells the page around the game that the game can be played. Safe to call more than once. */
export function loaded(): void {
  const g = globalThis as unknown as Record<symbol, unknown> & { parent?: { postMessage?: (message: unknown, targetOrigin: string) => void } };
  if (g[mark] === true) return;
  g[mark] = true;
  const parent = g.parent;
  if (parent && parent !== (g as unknown) && typeof parent.postMessage === "function") parent.postMessage({ type: "nimble-loaded" }, "*");
}

/** Whether the game runs inside a page that frames it, as on Nimble Fox; false on a plain local page. */
export function isFramed(): boolean {
  const g = globalThis as unknown as { parent?: unknown; window?: unknown; self?: unknown };
  return !!g.parent && g.parent !== g && g.parent !== g.window && g.parent !== g.self;
}
