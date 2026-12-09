// Suit or Number: a host-authoritative turn-based card game for 2 to 4 players.
//
// Porting a peer-to-peer host game (one on a relay such as EOS's or Steam's) to Nimble Fox maps like this:
//   create a lobby / session         -> mp.createRoom({ mode })        (the creator hosts)
//   join by lobby id / invite         -> mp.joinRoom(code), session.launch.room from an invite link
//   host starts the match             -> room.start(), then room.on("match") with phase "started" for everyone
//   host's authoritative state        -> stays in the host's page; public parts go out with room.setShared
//   host -> one client (hidden info)  -> room.send(type, data, { to: "player", playerId })
//   client -> host (RPC / input)      -> room.send(type, data, { to: "host" })
//   host migration                    -> room.on("host"): another player hosts when the host leaves
//   end of match / results            -> room.endMatch({ winner }), then room.playAgain() for a rematch
// The room only relays messages: the host's game deals, checks every move and decides who wins.
import { mp, room } from "./nimblefox.js";

const $ = (id) => document.getElementById(id);
const suits = ["♠", "♥", "♦", "♣"];
// Cards are 0..35: four suits of 1 to 9.
const suit = (c) => Math.floor(c / 9);
const rank = (c) => (c % 9) + 1;
const fits = (c, top) => suit(c) === suit(top) || rank(c) === rank(top);

let online = false;
let phase = "menu"; // menu, waiting, playing or over
let table = null; // what everyone sees: { top, turn, counts, deck }
let hand = []; // this player's cards
let winner = null;
const me = () => (online ? room.me?.id : "you");
const nameOf = (pid) => (online ? (room.players.find((p) => p.id === pid)?.name ?? "A player") : pid === "you" ? "You" : "The bot");

// ---- The host's game: only the host's page holds every hand. ----

let game = null; // { deck, hands: { pid: cards }, top, order, turn, passes }

function deal(order) {
  const deck = [...Array(36).keys()];
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  game = { deck, hands: {}, top: deck.pop(), order, turn: 0, passes: 0 };
  for (const pid of order) game.hands[pid] = deck.splice(-5);
  publish();
}

// Every move goes through here, the host's own included: a move out of turn or against the rules is ignored.
function applyMove(pid, move) {
  if (!game || game.order[game.turn] !== pid) return;
  const cards = game.hands[pid];
  if (move?.play !== undefined) {
    const i = cards.indexOf(move.play);
    if (i < 0 || !fits(move.play, game.top)) return;
    game.top = cards.splice(i, 1)[0];
    game.passes = 0;
    if (!cards.length) return finish(pid);
  } else if (game.deck.length) cards.push(game.deck.pop());
  else if (++game.passes >= game.order.length) return finish(fewest()); // the deck is out and nobody can play
  game.turn = (game.turn + 1) % game.order.length;
  publish();
}

function fewest() {
  const here = online ? game.order.filter((pid) => room.players.some((p) => p.id === pid)) : game.order;
  return here.reduce((best, pid) => (game.hands[pid].length < game.hands[best].length ? pid : best));
}

function publish() {
  const view = {
    top: game.top,
    turn: game.order[game.turn],
    counts: Object.fromEntries(game.order.map((pid) => [pid, game.hands[pid].length])),
    deck: game.deck.length,
  };
  hand = game.hands[me()];
  if (online) {
    room.setShared("table", view); // comes back to every page, this one included, as room.on("shared")
    // Each guest's hand goes to that guest only, after every move, so a guest who reconnects catches up.
    for (const pid of game.order) if (pid !== me()) room.send("hand", game.hands[pid], { to: "player", playerId: pid });
  } else {
    table = view;
    render();
    if (view.turn === "bot") setTimeout(botMove, 700);
  }
}

function finish(pid) {
  game = null;
  if (online) room.endMatch({ winner: pid }); // every page then gets room.on("match") with phase "over"
  else showOver(pid);
}

function botMove() {
  const card = game?.hands.bot.find((c) => fits(c, game.top));
  applyMove("bot", card === undefined ? { draw: true } : { play: card });
}

// ---- Every player's game ----

function move(m) {
  if (!online || room.isHost) applyMove(me(), m);
  else room.send("move", m, { to: "host" });
}

function showOver(pid) {
  phase = "over";
  winner = pid;
  render();
}

room.on("ready", () => {
  phase = "waiting";
  render();
});
room.on("join", render);
room.on("leave", () => {
  // A player left mid-match: the host ends it, the remaining player with the fewest cards winning.
  if (room.isHost && game) finish(fewest());
  render();
});
room.on("host", () => {
  // The old host's page held the hands, so its match can't go on: the new host ends it without a result.
  if (room.isHost && phase === "playing" && !game) room.endMatch();
  render();
});
room.on("match", ({ phase: matchPhase, standings }) => {
  if (matchPhase === "started") {
    phase = "playing";
    table = null;
    hand = [];
    if (room.isHost) deal(room.players.map((p) => p.id));
  } else showOver(standings?.find((s) => s.rank === 1)?.pid ?? null);
  render();
});
room.on("shared", (key) => {
  if (key !== "table") return;
  table = room.getShared("table");
  render();
});
room.on("event", ({ type, from, data }) => {
  // Trust a hand only from the host, and a move only as the host.
  if (type === "hand" && from === room.players.find((p) => p.isHost)?.id) {
    hand = data;
    render();
  } else if (type === "move" && room.isHost) applyMove(from, data);
});
room.on("closed", (reason) => {
  phase = "menu";
  say(`The room closed (${reason}).`);
  render();
});

const say = (text) => { $("status").textContent = text; };
const seat = (promise) =>
  promise.catch((error) => {
    phase = "menu";
    say(`${error.code ?? "Error"}: ${error.message}`);
    render();
  });
$("create").addEventListener("click", () => seat(mp.createRoom({ mode: "table" })));
$("join").addEventListener("click", () => seat(mp.joinRoom($("code").value.trim())));
$("start").addEventListener("click", () => room.start().catch((error) => say(error.message)));
$("copy").addEventListener("click", async () => {
  const { copied, url } = await room.copyInvite();
  say(copied ? "Invite link copied." : url);
});
$("draw").addEventListener("click", () => move({ draw: true }));
$("again").addEventListener("click", () => {
  if (online) return room.playAgain().catch((error) => say(error.message)); // room.on("match") then deals
  phase = "playing";
  deal(["you", "bot"]);
});

function cardFace(el, c) {
  el.textContent = `${rank(c)}${suits[suit(c)]}`;
  el.classList.toggle("red", suit(c) === 1 || suit(c) === 2);
}

function render() {
  const myTurn = phase === "playing" && table?.turn === me();
  $("menu").hidden = phase !== "menu" || !online;
  $("lobby").hidden = phase !== "waiting";
  $("start").hidden = !room.isHost;
  $("start").disabled = room.players.length < 2;
  $("table").hidden = phase !== "playing" || !table;
  $("over").hidden = phase !== "over";
  $("again").hidden = online && !room.isHost;

  if (phase === "waiting") {
    const names = room.players.map((p) => p.name + (p.isMe ? " (you)" : "")).join(", ");
    say(`Room ${room.code}: ${names}. ${room.isHost ? "Start when 2 to 4 are here." : "Waiting for the host to start."}`);
  } else if (phase === "playing" && table) {
    say(myTurn ? "Your turn." : `${nameOf(table.turn)}'s turn.`);
    cardFace($("top"), table.top);
    $("turn").textContent = `${table.deck} cards left to draw`;
    $("counts").textContent = Object.entries(table.counts).map(([pid, n]) => `${nameOf(pid)}: ${n}`).join(" · ");
    $("hand").replaceChildren(
      ...hand.map((c) => {
        const b = document.createElement("button");
        b.className = "card";
        cardFace(b, c);
        b.disabled = !myTurn || !fits(c, table.top);
        b.addEventListener("click", () => move({ play: c }));
        return b;
      }),
    );
    $("draw").disabled = !myTurn;
  } else if (phase === "over") say(winner === null ? "The match ended." : winner === me() ? "You win!" : `${nameOf(winner)} wins.`);
}

mp.loaded(); // the first screen shows: let the player's pointer and keys in (sent once per page)
const session = await mp.init();
online = session.available;
if (!online) {
  // No rooms here (a plain local page): practice against a bot, with the same host code. multiplayer.json's "solo".
  phase = "playing";
  deal(["you", "bot"]);
} else if (session.launch?.room) seat(mp.joinRoom(session.launch.room)); // opened from a friend's invite link
else {
  say("Create a room and invite friends, or join one by its code.");
  render();
}
