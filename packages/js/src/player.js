// nimble-player.js: Nimble Fox's player services for any HTML5 game. One file with no dependencies, which a game ships beside its own.
//
//   import { player } from "./nimble-player.js";
//   const me = await player.get(); // {id, name, guest, canSignIn}
//
// On the Nimble Fox game page the game runs in a sandboxed frame. player.get() asks the page with postMessage
// (nf:player:get, protocol 1) and the page answers from the player's own session: the game never holds a token. The
// answer is a pseudonym: `id` is this player's ID in this game (null for a visitor who has no account yet), and
// `name` a generated name, never their username.
//
// Where no Nimble Fox page answers (a file:// page, your own server, an embed, or a version whose
// Build/Web/nimblefox.json doesn't declare "player": true), player.get() resolves a stand-in, {id: "local-…", name,
// guest: true, canSignIn: false, local: true}, so the game works the same anywhere: outside a frame at once, and in a
// frame when nothing acks or answers within 1.5 s. The page acks at once (nf:player:pending) and then answers; after
// an ack the SDK waits up to 15 s. On the Nimble Fox game page (window.nimbleFox.store.available is true) it never
// gives a fake identity once the page has acked or answered (unless it answers NOT_SERVED, which is the same as no
// relay): an error answer, or no answer by 15 s, rejects with a
// NimblePlayerError {name, code, retryable, message}; retry when `retryable` is true. Never keep anything keyed on a
// `local-` id.

const protocol = 1;
const waitMs = 1500;
const answerMs = 15000;

// An error the game can act on: `code` says what went wrong, and `retryable` whether asking again may help.
export class NimblePlayerError extends Error {
  constructor(code, retryable, message) {
    super(message || `Nimble Fox couldn't say who is playing (${code}).`);
    this.name = "NimblePlayerError";
    this.code = code;
    this.retryable = retryable === true;
  }
}

// Whether this is the Nimble Fox game page: its player sets the store marker in the game's frame.
const onGamePage = () => globalThis.nimbleFox?.store?.available === true;

// 16 letters and digits: an envelope's session or requestId (8 to 64 letters, digits or hyphens).
function identifier() {
  const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (byte) => letters[byte % letters.length]).join("");
}

// This document's session, the same for each of its calls.
const session = `player-${identifier()}`;

// Whether player services answer this document: true once the page's relay acked or answered an nf:player:* request
// with anything but NOT_SERVED, false once it answered NOT_SERVED or nothing answered; undefined until asked.
let servedHere;

// The stand-in player, one per document.
let standIn;
let told = false;
function local() {
  if (!told) {
    told = true;
    globalThis.console?.info?.(
      "nimble-player: no Nimble Fox game page answered, so player.get() gives a local stand-in player (local: true). On nimblefox.ai, a version whose nimblefox.json declares \"player\": true gets the real player.",
    );
  }
  standIn ??= { id: `local-${identifier()}`, name: "Local Player", guest: true, canSignIn: false, local: true };
  return { ...standIn };
}

// The page that frames the game, or undefined outside a frame.
function framer() {
  const own = globalThis;
  const parent = own.parent;
  if (!parent || parent === own || parent === own.window || parent === own.self) return undefined;
  return parent;
}

function get() {
  const parent = framer();
  if (!parent || typeof globalThis.addEventListener !== "function") return Promise.resolve(local());
  const requestId = `get-${identifier()}`;
  return new Promise((resolve, reject) => {
    let timer;
    const finish = (settle, value) => {
      clearTimeout(timer);
      globalThis.removeEventListener?.("message", listener);
      settle(value);
    };
    const listener = (event) => {
      const reply = event.data;
      if (event.source !== parent || !reply || typeof reply !== "object") return;
      if (reply.requestId !== requestId || reply.session !== session) return;
      if (reply.type === "nf:player:pending") {
        // A relay is working on it: wait for its answer, up to 15 s from the call.
        servedHere ??= true;
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (onGamePage()) finish(reject, new NimblePlayerError("UNAVAILABLE", true, "Nimble Fox didn't answer in time. Try again."));
          else finish(resolve, local());
        }, Math.max(0, started + answerMs - Date.now()));
        return;
      }
      if (reply.type !== "nf:player:result") return;
      const error = reply.error && typeof reply.error === "object" ? reply.error : {};
      servedHere = error.code !== "NOT_SERVED";
      if (reply.ok === true && reply.value && typeof reply.value === "object") return finish(resolve, reply.value);
      // NOT_SERVED: the page doesn't serve player services to this browser (switched off or paused while it was
      // open), which is the same as no relay: the stand-in, wherever the game runs.
      if (!onGamePage() || error.code === "NOT_SERVED") return finish(resolve, local());
      finish(reject, new NimblePlayerError(typeof error.code === "string" ? error.code : "SERVER_ERROR", error.retryable === true, typeof error.message === "string" ? error.message : undefined));
    };
    const started = Date.now();
    globalThis.addEventListener("message", listener);
    // No ack and no answer within 1.5 s: no relay here.
    timer = setTimeout(() => finish(resolve, local()), waitMs);
    try {
      parent.postMessage({ type: "nf:player:get", protocol, session, requestId }, "*");
    } catch {
      finish(resolve, local());
    }
  });
}

// --- player.signIn() ------------------------------------------------------------------------------------
//
//   button.addEventListener("click", async () => {
//     try {
//       const result = await player.signIn(); // {signedIn: false, reason: "cancelled"}, or the game restarts signed in
//     } catch (error) { /* NimblePlayerError: NEEDS_GESTURE (call it from a tap or key press), BUSY (already open) */ }
//   });
//
// Call it straight from the player's tap or key press, before any await: the page opens Nimble Fox's sign-in only
// while that tap is fresh. It posts nf:player:sign-in at once, then flushes `saves` while the sign-in shows. If the
// player signs in, the page restarts the game, signed in, with its save kept, and this promise never settles (the new
// document's player.get() says guest: false). Closing the sign-in resolves {signedIn: false, reason: "cancelled"};
// after a close the page waits 30 s, then 60 s, before it opens again, and after a third close not until a reload
// (NEEDS_GESTURE meanwhile). Offer it only while player.get() says canSignIn. Outside a frame it resolves
// {signedIn: false, reason: "unavailable"}; in a frame no Nimble Fox page answers, it never settles.
function signIn() {
  const parent = framer();
  if (!parent || typeof globalThis.addEventListener !== "function") return Promise.resolve({ signedIn: false, reason: "unavailable" });
  const requestId = `signin-${identifier()}`;
  const answered = new Promise((resolve, reject) => {
    const listener = (event) => {
      const reply = event.data;
      if (event.source !== parent || !reply || typeof reply !== "object" || reply.type !== "nf:player:result") return;
      if (reply.requestId !== requestId || reply.session !== session) return;
      globalThis.removeEventListener?.("message", listener);
      if (reply.ok === true) resolve(reply.value);
      else reject(refusal(reply.error));
    };
    globalThis.addEventListener("message", listener);
  });
  // In the caller's task, so the page reads the tap's activation as it arrives.
  try {
    parent.postMessage({ type: "nf:player:sign-in", protocol, session, requestId }, "*");
  } catch {
    return Promise.resolve({ signedIn: false, reason: "unavailable" });
  }
  savesFlushForSignIn();
  return answered;
}

export const player = Object.freeze({ get, signIn });
// --- end -------------------------------------------------------------------------------------------------

// --- /S6: per-game data and achievements ------------------------------------------------------------------
//
//   import { data, achievements, NimblePlayerError } from "./nimble-player.js"; // NimblePlayerError is S1's
//   await data.set("settings", { volume: 0.5 });       // → {revision}; {pending: true} before the player's first tap
//   await data.get("settings");                         // → the value, or null
//   await data.all();                                   // → {values, revisions}
//   await data.set("coins", 10, { ifRevision });        // only over that revision, else NimblePlayerError CONFLICT
//   await achievements.unlock("first-win");             // → {value, unlocked, new}
//   await achievements.progress("collector", 12);       // the highest value counts; unlocks at its goal
//   await achievements.list();                          // → [{id, title?, description?, hidden, goal, value, unlocked}]
//   const stop = data.onRefused(({ key, code }) => {}); // a held write refused later; achievements.onRefused gets {id, code}
//
// The page keeps them for this player in this game: only they read them. Limits: keys ^[a-z0-9][a-z0-9_.-]{0,63}$, at
// most 64; a value's JSON at most 16 KiB; 128 KiB a game (32 KiB without an account); 60 writes and 120 reads a minute.
// Achievements are declared in Build/Web/nimblefox.json's "achievements" beside "player": true. A refusal rejects with
// a NimblePlayerError {code, retryable, message}, plus CONFLICT's value and revision and LIMIT_RATE's retryAfter.
// Before a visitor's first tap or key press the page holds their writes ({pending: true}) and reads return them; they
// are lost if the page closes first. A write the page keeps for this page only answers {local: true} (an under-13
// member, a spent guest budget, or past 64 held keys or 100 held ids): reads on this page return it, and it is never
// sent. A held write that isn't kept once sent calls data.onRefused or achievements.onRefused listeners with {key,
// code, retryable: false, message} or {id, …}, where code is the server's final refusal (such as TOO_LARGE or
// UNKNOWN_ACHIEVEMENT), NOT_SERVED (the services were switched off: set the value again to keep it on this page, in
// memory), or AUTH_CHANGED (the player signed in or out before it was sent, or the account couldn't be confirmed: it
// wasn't kept); the page retries a retryable refusal itself. A listener hears only refusals that arrive after it is
// added, and only this document's. With no page answering (outside a frame at once, or no ack within 1.5 s), or the
// page saying the services aren't served (NOT_SERVED), both run in memory with local: true and never reject, so the
// game works the same anywhere. Once the page acks, a call waits for its answer up to 15 s; on the Nimble Fox game page
// it then rejects UNAVAILABLE (retryable) rather than keep anything in memory.

// A refusal as S1's NimblePlayerError (above), with the error's other fields, such as CONFLICT's value and revision
// and LIMIT_RATE's retryAfter, as its properties.
function refusal(error) {
  const fields = error && typeof error === "object" ? error : {};
  const thrown = new NimblePlayerError(
    typeof fields.code === "string" ? fields.code : "SERVER_ERROR",
    fields.retryable === true,
    typeof fields.message === "string" ? fields.message : "Nimble Fox refused the request.",
  );
  for (const [name, value] of Object.entries(fields)) if (!["code", "retryable", "message", "name", "stack"].includes(name)) thrown[name] = value;
  return thrown;
}

// This document's held writes (answered {pending: true}), by requestId, with their part ("data" or "achievements"), key
// or id and page: the latest per key or id, the one whose later refusal the page posts. And the onRefused listeners.
const held = new Map();
const heldLatest = new Map();
const refusedListeners = { data: new Set(), achievements: new Set() };
let hearing = false;
function hold(part, name, requestId, parent) {
  const before = heldLatest.get(`${part}:${name}`);
  if (before) held.delete(before);
  heldLatest.set(`${part}:${name}`, requestId);
  held.set(requestId, { part, name, parent });
  if (!hearing && typeof globalThis.addEventListener === "function") {
    hearing = true;
    globalThis.addEventListener("message", refusedLater);
  }
}
// The page's second nf:player:result for a held write: ok:false with a final error.
function refusedLater(event) {
  const reply = event.data;
  if (!reply || typeof reply !== "object" || reply.type !== "nf:player:result" || reply.ok !== false || reply.session !== session) return;
  const entry = held.get(reply.requestId);
  if (!entry || event.source !== entry.parent) return;
  const error = reply.error && typeof reply.error === "object" ? reply.error : {};
  if (error.retryable === true) return;
  held.delete(reply.requestId);
  heldLatest.delete(`${entry.part}:${entry.name}`);
  const refused = {
    [entry.part === "data" ? "key" : "id"]: entry.name,
    code: typeof error.code === "string" ? error.code : "SERVER_ERROR",
    retryable: false,
    message: typeof error.message === "string" ? error.message : "Nimble Fox refused the request.",
  };
  for (const listener of [...refusedListeners[entry.part]]) {
    try {
      listener({ ...refused });
    } catch (thrown) {
      globalThis.console?.error?.(thrown);
    }
  }
}
function onRefused(part) {
  return (listener) => {
    if (typeof listener !== "function") throw new TypeError(`${part}.onRefused needs a function.`);
    refusedListeners[part].add(listener);
    return () => void refusedListeners[part].delete(listener);
  };
}

const noAnswer = Symbol("no answer");
// Asks the page: resolves the result's value, or rejects an ok:false with a
// NimblePlayerError carrying the server's code, retryable and other fields. noAnswer (memory) outside a frame at once,
// with neither an ack nor a result within 1.5 s, and for NOT_SERVED (the switch turned off mid-session). After the
// page's ack (nf:player:pending) it waits up to 15 s from the call: on the Nimble Fox game page it then rejects
// UNAVAILABLE, never memory, so a slow answer can't silently drop a write; elsewhere it gives memory. A write named by
// `heldAs` ({part, name}) answered {pending: true} is noted as held, for onRefused.
function ask(type, fields, heldAs) {
  const parent = framer();
  if (!parent || typeof globalThis.addEventListener !== "function") return Promise.resolve(noAnswer);
  const requestId = `${type.slice(3, 6)}-${identifier()}`;
  return new Promise((resolve, reject) => {
    let timer;
    const started = Date.now();
    const done = (settle, value) => {
      clearTimeout(timer);
      globalThis.removeEventListener?.("message", listener);
      settle(value);
    };
    const listener = (event) => {
      const reply = event.data;
      if (event.source !== parent || !reply || typeof reply !== "object") return;
      if (reply.requestId !== requestId || reply.session !== session) return;
      if (reply.type === "nf:player:pending") {
        servedHere ??= true;
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (onGamePage()) done(reject, new NimblePlayerError("UNAVAILABLE", true, "Nimble Fox didn't answer in time. Try again."));
          else done(resolve, noAnswer);
        }, Math.max(0, started + answerMs - Date.now()));
        return;
      }
      if (reply.type !== "nf:player:result") return;
      servedHere = !(reply.ok !== true && reply.error && typeof reply.error === "object" && reply.error.code === "NOT_SERVED");
      if (reply.ok === true) {
        if (heldAs && reply.value && typeof reply.value === "object" && reply.value.pending === true) hold(heldAs.part, heldAs.name, requestId, parent);
        return done(resolve, reply.value);
      }
      if (reply.error && typeof reply.error === "object" && reply.error.code === "NOT_SERVED") return done(resolve, noAnswer);
      done(reject, refusal(reply.error));
    };
    globalThis.addEventListener("message", listener);
    timer = setTimeout(() => done(resolve, noAnswer), waitMs);
    try {
      parent.postMessage({ type, protocol, session, requestId, ...fields }, "*");
    } catch {
      done(resolve, noAnswer);
    }
  });
}

let toldStore = false;
function localStore() {
  if (!toldStore) {
    toldStore = true;
    globalThis.console?.info?.(
      "nimble-player: no Nimble Fox game page answered, so data and achievements are kept in memory for this page (local: true).",
    );
  }
}
const clone = (value) => (value === undefined ? null : JSON.parse(JSON.stringify(value)));

// In memory, where no page answers.
const memory = { values: new Map(), revisions: new Map(), achievements: new Map(), next: 1 };

export const data = Object.freeze({
  async set(key, value, options) {
    const fields = { key, value };
    if (options && typeof options === "object" && "ifRevision" in options) fields.ifRevision = options.ifRevision;
    const answer = await ask("nf:data:set", fields, { part: "data", name: key });
    if (answer !== noAnswer) return answer;
    localStore();
    const revision = `local-${memory.next++}`;
    memory.values.set(key, clone(value));
    memory.revisions.set(key, revision);
    return { revision, local: true };
  },
  async get(key) {
    const answer = await ask("nf:data:get", { key });
    if (answer !== noAnswer) return answer;
    localStore();
    return memory.values.has(key) ? clone(memory.values.get(key)) : null;
  },
  async all() {
    const answer = await ask("nf:data:all", {});
    if (answer !== noAnswer) return answer;
    localStore();
    return { values: Object.fromEntries([...memory.values].map(([key, value]) => [key, clone(value)])), revisions: Object.fromEntries(memory.revisions), local: true };
  },
  onRefused: onRefused("data"),
});

function localAchievement(id, value) {
  localStore();
  const before = memory.achievements.get(id) ?? { value: 0, unlocked: false };
  const next = { value: Math.max(before.value, value ?? 0), unlocked: before.unlocked || value === undefined };
  memory.achievements.set(id, next);
  return { value: next.value, unlocked: next.unlocked, new: next.unlocked && !before.unlocked, local: true };
}

export const achievements = Object.freeze({
  async unlock(id) {
    const answer = await ask("nf:ach:unlock", { id }, { part: "achievements", name: id });
    return answer !== noAnswer ? answer : localAchievement(id);
  },
  async progress(id, value) {
    const answer = await ask("nf:ach:progress", { id, value }, { part: "achievements", name: id });
    return answer !== noAnswer ? answer : localAchievement(id, value);
  },
  async list() {
    const answer = await ask("nf:ach:list", {});
    if (answer !== noAnswer) return answer;
    localStore();
    return [...memory.achievements].map(([id, { value, unlocked }]) => ({ id, value, unlocked, local: true }));
  },
  onRefused: onRefused("achievements"),
});
// --- end /S6 ----------------------------------------------------------------------------------------------
// ==== saves ======================================================================
//
//   import { saves } from "./nimble-player.js";
//   const progress = (await saves.load()) ?? { level: 1 };   // the parsed save, or null for none yet
//   saves.save(progress);                                     // true when queued, false when ignored; never throws
//   saves.save(progress, { progress: progress.level });       // optional: how far the player is (higher is further)
//   saves.status;                                             // "synced" | "local" | "waiting" | "blocked"
//   saves.on("status", ({ status, code }) => {});             // returns a function that removes the listener
//
// saves speaks save protocol 1 exactly (nf:save:load, nf:save:write, nf:save:flush): the game page's own save
// keeper stores the save on this device for a guest and in the player's account for a member. Load before you save: a
// save() before load() has settled is ignored (it returns false), so a save never replaces progress the game hasn't
// seen. Saves are debounced to about one a second; a save() while the page is hidden goes at once (the latest of a
// burst in one hide handler, once). Errors never throw from save(); they show in `status` (blocked) with `code`. Only
// load() rejects, with an Error carrying `code` and `retryable`, when the page can't read the save (LOAD_FAILED): show
// a retry, never start over unknown progress.
//
// The optional `progress` hint, a finite number where higher means further, lets the platform keep the
// furthest save when a browser's progress and an account's meet (the higher hint wins; without hints on both, the
// later save). It is sent only where player services answer this document: the first save with a hint asks the page
// once (nf:player:get), and where nothing answers, or the page says the services aren't served, the write is
// own message without it. A flush on hide carries it only once the page has taken a hinted write, so a closing page
// never loses a save to a hint its page doesn't take. A hint that isn't a finite number is left out.
//
// Where nothing answers (outside a frame at once; in a frame, after 1.5 s), saves run in memory with `local: true`, for
// this page only, and the game works the same. On the Nimble Fox game page itself (the player's store script marks it,
// window.nimbleFox.store.available === true) saves never fall back to memory: load() waits up to 15 s for the page.

const savesWaitMs = 15_000;
const saveLimitBytes = 524_288;
// Codes after which says to stop writing and load again in a fresh document (the page restarts the frame).
const savesStopCodes = ["LEASE", "CONFLICT", "AUTH_CHANGED", "UNSUPPORTED_PROTOCOL"];
// Codes for a write the keeper couldn't store on the device this time: the value stays unsent and goes again.
const savesRetryCodes = ["STORAGE_UNAVAILABLE", "LOCAL_QUOTA"];
const savesRetryFirstMs = 1_000;
const savesRetryMaxMs = 8_000;

let savesHost; // the framing page that answered, once load() has asked
let savesMode = "idle"; // idle | loading | ready | memory
let savesLoading; // the in-flight load() promise
let savesAnswered = false; // a keeper has answered this document at least once
let savesLease;
let savesSeq = 0; // the highest seq posted
let savesLimit = saveLimitBytes;
let savesLatest = null; // the JSON text of the latest save, or null for none
let savesLatestProgress; // the latest save's progress hint, or undefined for none
let savesHintProbe; // the one ask whether player services answer this document, while it is unsettled
let savesHintTaken = false; // the page's keeper acked a hinted write: a hide flush may carry the hint too
let savesDirty = false; // savesLatest hasn't been posted yet
let savesTimer;
let savesFlushNext = false; // the unsent value was a refused hide flush: send it again as a flush
let savesRetryMs = savesRetryFirstMs;
let savesGen = 0; // counts the values save() took; savesLatest is value savesGen
let savesRefusedGen = -1; // the latest value taken when save() last refused one itself (TOO_LARGE, BAD_JSON)
let savesRefusedSeq = -1; // the highest seq that carried a value taken before that refusal
let savesHideQueued = false; // a hidden save's flush is queued for after the current task's code
let savesStopped = false;
let savesStatus = "waiting";
let savesCode = null;
let savesWarned = false;
const savesRequests = new Map(); // requestId → {kind, text?, resolve?, reject?, timer?}
const savesListeners = new Set();

function utf8Bytes(text) {
  if (typeof TextEncoder === "function") return new TextEncoder().encode(text).length;
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit < 0xdc00 && i + 1 < text.length) { bytes += 4; i++; }
    else bytes += 3;
  }
  return bytes;
}

// refuses JSON text with a lone surrogate, raw or escaped, in a string or a key.
const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
function wellFormedJson(text) {
  if (loneSurrogate.test(text)) return false;
  // JSON.stringify escapes a lone surrogate (\udXXX), so look inside only when the text has such an escape.
  if (!/\\u[dD][89a-fA-F]/.test(text)) return true;
  const pending = [JSON.parse(text)];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === "string" && loneSurrogate.test(item)) return false;
    if (item && typeof item === "object")
      for (const [key, value] of Object.entries(item)) {
        if (loneSurrogate.test(key)) return false;
        pending.push(value);
      }
  }
  return true;
}

const savesHidden = () => globalThis.document?.visibilityState === "hidden";

function setSavesStatus(status, code = null, always = false) {
  if (!always && status === savesStatus && code === savesCode) return;
  savesStatus = status;
  savesCode = code;
  for (const listener of [...savesListeners]) {
    try {
      listener({ status, code });
    } catch (error) {
      globalThis.console?.error?.(error);
    }
  }
}

function savesError(code, retryable, message) {
  return new NimblePlayerError(code, retryable, message || `Nimble Fox couldn't load this game's save (${code}).`);
}

function savesParse(text) {
  return text === null ? null : JSON.parse(text);
}

// In memory, for this page only: nothing answers, so nothing more is posted.
function savesInMemory() {
  savesMode = "memory";
  savesLease = undefined;
  savesDirty = false;
  clearTimeout(savesTimer);
  savesTimer = undefined;
  for (const request of savesRequests.values()) clearTimeout(request.timer);
  savesRequests.clear();
  globalThis.removeEventListener?.("message", savesOnMessage);
  globalThis.console?.info?.(
    "nimble-player: no Nimble Fox game page answered, so saves run in memory for this page only (saves.local is true).",
  );
  setSavesStatus("local", null, true);
}

function savesPost(message) {
  try {
    savesHost.postMessage({ protocol, session, ...message }, "*");
    return true;
  } catch {
    return false;
  }
}

function savesStop(code) {
  savesStopped = true;
  savesDirty = false;
  clearTimeout(savesTimer);
  savesTimer = undefined;
  setSavesStatus("blocked", code);
}

// Posts the latest unsent value as a write, or as a flush on hide. A hide's resend (savesOnHide) says whether
// it goes "plain" or "hinted".
function savesSend(type, resend) {
  clearTimeout(savesTimer);
  savesTimer = undefined;
  if (!savesDirty || savesStopped || savesMode !== "ready" || !savesLease) return;
  // A hint goes only where player services answer. A write waits for the one ask; a flush (the page may
  // be closing, with no turn left for a resend) goes at once, and carries the hint only once the keeper has taken one
  // (where player services serve but the keeper doesn't take hints, a hinted flush would be refused and lost).
  if (savesLatestProgress !== undefined && servedHere === undefined && type === "nf:save:write") {
    savesProbeServed().then(() => savesSend(type));
    return;
  }
  const progress =
    resend !== undefined
      ? resend === "hinted" ? savesLatestProgress : undefined
      : servedHere === true && (type === "nf:save:write" || savesHintTaken) ? savesLatestProgress : undefined;
  // --- end
  const requestId = `save-${identifier()}`;
  const text = savesLatest;
  savesDirty = false;
  savesFlushNext = false;
  savesSeq += 1;
  // A value taken before the refusal, posted (or posted again) after it, still counts as earlier.
  if (savesRefusedGen >= 0 && savesGen <= savesRefusedGen) savesRefusedSeq = savesSeq;
  savesRequests.set(requestId, { kind: "write", type, text, seq: savesSeq, progress, resent: resend !== undefined });
  const posted = savesPost({ type, requestId, lease: savesLease, seq: savesSeq, schemaVersion: 1, data: text, ...(progress === undefined ? {} : { progress }) });
  if (!posted) {
    savesRequests.delete(requestId);
    savesDirty = true;
    setSavesStatus("waiting");
    savesSchedule();
  }
}

// Asks once whether player services answer this document (servedHere), unless a call has told already.
function savesProbeServed() {
  if (servedHere !== undefined) return Promise.resolve();
  savesHintProbe ??= ask("nf:player:get", {}).then(
    (value) => {
      servedHere = value !== noAnswer;
    },
    // An error answer is still an answer from player services.
    () => {
      servedHere = true;
    },
  );
  return savesHintProbe;
}
// --- end

// One write at most a second after the first unsent save(), carrying the latest value (a capped debounce).
// A resend while the page is hidden, or of a refused hide flush, goes as a flush.
function savesSchedule(ms = 1_000) {
  if (savesTimer === undefined)
    savesTimer = setTimeout(() => savesSend(savesFlushNext || savesHidden() ? "nf:save:flush" : "nf:save:write"), ms);
}

// The refused value goes again after `ms`, unless a newer one is already on its way.
function savesResend(request, ms) {
  if (!savesDirty && request.text === savesLatest) {
    savesDirty = true;
    if (request.type === "nf:save:flush") savesFlushNext = true;
  }
  clearTimeout(savesTimer);
  savesTimer = undefined;
  if (savesDirty) savesSchedule(ms);
}

function savesOnHide(event) {
  if (event?.type === "visibilitychange" && globalThis.document?.visibilityState !== "hidden") return;
  // Until the page has taken a hint, a hinted write of the latest value still unanswered
  // may be refused for its hint with no turn left to resend it. The hide sends that value again, once: a plain flush,
  // which a keeper that doesn't take hints stores, then the hinted one, which a keeper that takes them holds last.
  const hinted = (request) => request.kind === "write" && request.progress !== undefined && request.text === savesLatest;
  if (!savesHintTaken && !savesDirty && [...savesRequests.values()].some((request) => hinted(request) && !request.resent)) {
    for (const request of savesRequests.values()) if (hinted(request)) request.resent = true;
    for (const resend of ["plain", "hinted"]) {
      savesDirty = true;
      savesSend("nf:save:flush", resend);
    }
    return;
  }
  // --- end
  if (savesDirty) savesSend("nf:save:flush");
}

function savesOnMessage(event) {
  const m = event?.data;
  if (!savesHost || event.source !== savesHost || !m || typeof m !== "object" || m.session !== session) return;
  if (m.type === "nf:save:status") {
    if (savesStopped || savesMode !== "ready" || (savesLease && m.lease !== undefined && m.lease !== savesLease)) return;
    // News of values posted before save() last refused one doesn't hide that refusal; a cloud block still shows.
    if (m.state !== "blocked" && Number.isSafeInteger(m.seq) && m.seq <= savesRefusedSeq && savesStatus === "blocked") return;
    if (m.state === "synced") {
      // An older snapshot landing never marks a newer one synced.
      if (savesDirty || (Number.isSafeInteger(m.seq) && m.seq < savesSeq)) return;
      setSavesStatus("synced");
    } else if (m.state === "pending" || m.state === "offline") setSavesStatus("waiting");
    else if (m.state === "blocked") {
      const code = typeof m.code === "string" ? m.code : "BLOCKED";
      if (savesStopCodes.includes(code)) savesStop(code);
      else setSavesStatus("blocked", code);
    }
    return;
  }
  const request = savesRequests.get(m.requestId);
  if (!request) return;
  savesAnswered = true;
  if (request.kind === "load") {
    if (m.type === "nf:save:error" && m.code === "RATE_LIMITED") {
      // Ask again after the keeper's back-off, within the same wait.
      savesRequests.delete(m.requestId);
      setTimeout(() => savesAskLoad(request), Math.max(0, Number(m.retryAfterMs) || 1_000));
      return;
    }
    if (m.type !== "nf:save:data" && m.type !== "nf:save:error") return;
    savesRequests.delete(m.requestId);
    clearTimeout(request.timer);
    if (m.type === "nf:save:error") {
      const code = typeof m.code === "string" ? m.code : "LOAD_FAILED";
      savesMode = "idle";
      savesLoading = undefined;
      setSavesStatus("blocked", code);
      request.reject(savesError(code, m.retryable, typeof m.message === "string" ? m.message : undefined));
      return;
    }
    let value;
    try {
      value = savesParse(typeof m.data === "string" ? m.data : null);
    } catch {
      savesMode = "idle";
      savesLoading = undefined;
      setSavesStatus("blocked", "BAD_JSON");
      request.reject(savesError("BAD_JSON", false, "The save the page gave isn't valid JSON."));
      return;
    }
    savesMode = "ready";
    savesLoading = undefined;
    savesLease = m.lease;
    savesLatest = typeof m.data === "string" ? m.data : null;
    if (Number.isSafeInteger(m.maxBytes) && m.maxBytes > 0) savesLimit = m.maxBytes;
    setSavesStatus(m.scope === "cloud" ? (m.pending === true ? "waiting" : "synced") : "local", null, true);
    request.resolve(value);
    return;
  }
  // A write's or flush's reply.
  if (m.type === "nf:save:ack") {
    savesRequests.delete(m.requestId);
    if (request.progress !== undefined) savesHintTaken = true; // --- (n5)
    if (savesStopped) return;
    savesRetryMs = savesRetryFirstMs;
    // An ack for a value posted before a later refusal doesn't hide that refusal.
    if (request.seq <= savesRefusedSeq) return;
    savesRefusedSeq = -1;
    savesRefusedGen = -1;
    setSavesStatus(m.cloud === "synced" ? "synced" : m.cloud === "pending" ? "waiting" : "local");
  } else if (m.type === "nf:save:error") {
    savesRequests.delete(m.requestId);
    if (savesStopped) return;
    const code = typeof m.code === "string" ? m.code : "STORAGE_UNAVAILABLE";
    // A keeper that doesn't take the hint (player services serve, but not the move) refuses it as an
    // unknown key: this document sends no more hints, and the value goes again as its own write.
    if (code === "BAD_REQUEST" && request.progress !== undefined) {
      servedHere = false;
      savesResend(request, 0);
      return;
    }
    // --- end
    if (code === "RATE_LIMITED") {
      setSavesStatus("waiting");
      savesResend(request, Math.max(0, Number(m.retryAfterMs) || 1_000));
    } else if (savesStopCodes.includes(code)) savesStop(code);
    else {
      setSavesStatus("blocked", code);
      // Not stored on the device this time: try again, backing off 1, 2, 4, then 8 s; a hide flushes it meanwhile.
      if (savesRetryCodes.includes(code)) {
        savesResend(request, savesRetryMs);
        savesRetryMs = Math.min(savesRetryMs * 2, savesRetryMaxMs);
      }
    }
  }
}

function savesAskLoad(request) {
  if (savesMode !== "loading") return;
  const requestId = `load-${identifier()}`;
  savesRequests.set(requestId, request);
  if (!savesPost({ type: "nf:save:load", requestId })) savesRequests.delete(requestId);
}

function load() {
  if (savesMode === "ready" || savesMode === "memory") {
    try {
      return Promise.resolve(savesParse(savesLatest));
    } catch {
      return Promise.resolve(null);
    }
  }
  if (savesLoading) return savesLoading;
  const parent = framer();
  if (!parent || typeof globalThis.addEventListener !== "function") {
    savesInMemory();
    return Promise.resolve(null);
  }
  if (!savesHost) {
    savesHost = parent;
    globalThis.addEventListener("message", savesOnMessage);
    globalThis.addEventListener("pagehide", savesOnHide);
    globalThis.addEventListener("visibilitychange", savesOnHide);
  }
  savesMode = "loading";
  // The game page answers however slowly its /api/me comes; elsewhere silence means no keeper.
  const answeredHost = savesAnswered || onGamePage();
  if (answeredHost) setSavesStatus("waiting");
  savesLoading = new Promise((resolve, reject) => {
    const request = { kind: "load", resolve, reject };
    request.timer = setTimeout(() => {
      for (const [id, pending] of savesRequests) if (pending === request) savesRequests.delete(id);
      savesLoading = undefined;
      if (!answeredHost) {
        savesInMemory();
        resolve(null);
        return;
      }
      savesMode = "idle";
      setSavesStatus("blocked", "LOAD_FAILED");
      reject(savesError("LOAD_FAILED", true, "The game page didn't answer with this game's save in time. Try loading again."));
    }, answeredHost ? savesWaitMs : waitMs);
    savesAskLoad(request);
  });
  return savesLoading;
}

function save(value, options) {
  if (savesStopped) return false;
  if (savesMode !== "ready" && savesMode !== "memory") {
    if (!savesWarned) {
      savesWarned = true;
      globalThis.console?.warn?.(
        "nimble-player: saves.save() before saves.load() has settled is ignored, so a save never replaces progress the game hasn't loaded. Await saves.load() first.",
      );
    }
    return false;
  }
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    text = undefined;
  }
  const refused = typeof text !== "string" || !wellFormedJson(text) ? "BAD_JSON" : utf8Bytes(text) > savesLimit ? "TOO_LARGE" : null;
  if (refused) {
    savesRefusedGen = savesGen;
    savesRefusedSeq = savesSeq;
    setSavesStatus("blocked", refused);
    return false;
  }
  savesLatest = text;
  // ---
  const hint = options && typeof options === "object" ? options.progress : undefined;
  savesLatestProgress = typeof hint === "number" && Number.isFinite(hint) ? hint : undefined;
  // --- end
  savesGen += 1;
  if (savesMode === "memory") {
    setSavesStatus("local");
    return true;
  }
  savesDirty = true;
  // While hidden (a game's own hide or pagehide handler, or a background autosave), the page may be closing: flush
  // the latest value once the handler's code has run, with no timer, so a burst of saves in one handler is one flush
  // and stays under the keeper's 4 outstanding requests.
  if (savesHidden()) {
    if (!savesHideQueued) {
      savesHideQueued = true;
      queueMicrotask(() => {
        savesHideQueued = false;
        savesSend("nf:save:flush");
      });
    }
  } else savesSchedule();
  return true;
}

function on(event, listener) {
  if (event !== "status" || typeof listener !== "function") return () => {};
  savesListeners.add(listener);
  return () => {
    savesListeners.delete(listener);
  };
}

// The save flushed while the sign-in shows (player.signIn, above): the latest unsent value as a flush, or,
// with nothing unsent, an empty flush under the lease, which the page answers once what it has is stored.
function savesFlushForSignIn() {
  if (savesStopped || savesMode !== "ready" || !savesLease) return;
  if (savesDirty) return savesSend("nf:save:flush");
  savesPost({ type: "nf:save:flush", requestId: `save-${identifier()}`, lease: savesLease });
}
// --- end

export const saves = Object.freeze({
  load,
  save,
  on,
  get status() {
    return savesStatus;
  },
  get code() {
    return savesCode;
  },
  get local() {
    return savesMode === "memory";
  },
});
// ==== end of saves ====================================================================================================
