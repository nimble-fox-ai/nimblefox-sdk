// The smallest real-time room: create a room or join one by its code, and everyone sees everyone's dot.
import { mp, room } from "./nimblefox.js";

const $ = (id) => document.getElementById(id);
const canvas = $("screen"), ctx = canvas.getContext("2d");
const colors = ["#ff9f43", "#54a0ff", "#1dd1a1", "#ff6b6b", "#feca57", "#5f27cd", "#48dbfb", "#ff9ff3", "#c8d6e5", "#10ac84", "#ee5253", "#f368e0"];
const me = { x: 0.5, y: 0.5 }; // fractions of the screen, so every screen size agrees
const keys = new Set();
let seated = false;

canvas.addEventListener("pointermove", (e) => { me.x = e.clientX / canvas.clientWidth; me.y = e.clientY / canvas.clientHeight; });
addEventListener("keydown", (e) => keys.add(e.key));
addEventListener("keyup", (e) => keys.delete(e.key));

const say = (text) => { $("status").textContent = text; };
const showMenu = (show) => { $("menu").hidden = !show; };

room.on("ready", () => {
  seated = true;
  showMenu(false);
  $("copy").hidden = false;
});
room.on("closed", (reason) => {
  seated = false;
  $("copy").hidden = true;
  showMenu(true);
  say(`Room closed (${reason}).`);
});

// Errors come back as rejections with a `code`, such as ROOM_NOT_FOUND or ROOM_FULL.
const seat = (promise) =>
  promise.catch((error) => {
    say(`${error.code ?? "Error"}: ${error.message}`);
    showMenu(true);
  });
$("create").addEventListener("click", () => seat(mp.createRoom({ mode: "play" })));
$("join").addEventListener("click", () => seat(mp.joinRoom($("code").value.trim())));
$("copy").addEventListener("click", async () => {
  const { copied, url } = await room.copyInvite(); // from a click, so the clipboard is allowed
  say(copied ? "Invite link copied." : url);
});

function frame() {
  const w = (canvas.width = canvas.clientWidth), h = (canvas.height = canvas.clientHeight);
  me.x = Math.min(1, Math.max(0, me.x + ((keys.has("ArrowRight") ? 1 : 0) - (keys.has("ArrowLeft") ? 1 : 0)) * 0.01));
  me.y = Math.min(1, Math.max(0, me.y + ((keys.has("ArrowDown") ? 1 : 0) - (keys.has("ArrowUp") ? 1 : 0)) * 0.01));
  ctx.fillStyle = "#10131a";
  ctx.fillRect(0, 0, w, h);
  const dot = (p, color) => { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(p.x * w, p.y * h, 18, 0, Math.PI * 2); ctx.fill(); };
  if (seated) {
    room.setMine({ x: me.x, y: me.y }); // the SDK sends it at most every 50 ms
    for (const player of room.players) {
      const p = player.isMe ? me : room.getState(player.id);
      if (p && typeof p.x === "number") dot(p, colors[player.color % colors.length]);
    }
    say(`Room ${room.code} · ${room.players.length} playing`);
  } else dot(me, colors[0]);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
mp.loaded(); // the first screen shows: let the player's pointer and keys in (sent once per page)

// mp.init() answers within 3 s. Outside a Nimble Fox page (or `npx nimblefox dev`) there are no rooms: play alone.
const session = await mp.init();
if (!session.available) say("Playing alone: online play isn't available here.");
else if (session.launch?.room) seat(mp.joinRoom(session.launch.room)); // opened from a friend's invite link
else {
  say("Create a room, or join one by its code.");
  showMenu(true);
}
