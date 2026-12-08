const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false } });
const PORT = process.env.PORT || 3000;
const rooms = new Map();

app.use(express.static("public"));
app.get("/health", (_req, res) => res.json({ ok: true, game: "Haunted Arcade" }));

function makeCode() {
  let code;
  do { code = crypto.randomBytes(3).toString("hex").toUpperCase(); }
  while (rooms.has(code));
  return code;
}
function cleanName(value) {
  return String(value || "Player").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, 18) || "Player";
}
function publicPlayers(room) {
  return [...room.players.values()].map(p => ({
    id: p.id, name: p.name, x: p.x, y: p.y, angle: p.angle, score: p.score, cosmetics: p.cosmetics || {}
  }));
}
function broadcastRoom(code) {
  const room = rooms.get(code);
  if (!room) return;
  io.to(code).emit("room-state", {
    code, players: publicPlayers(room), hostId: room.hostId,
    private: room.private, maxPlayers: 20
  });
}
function leaveRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  socket.leave(code);
  socket.data.roomCode = null;
  if (!room) return;
  room.players.delete(socket.id);
  if (room.hostId === socket.id) room.hostId = room.players.keys().next().value || null;
  if (room.players.size === 0) rooms.delete(code);
  else broadcastRoom(code);
}

io.on("connection", socket => {
  socket.on("list-rooms", () => {
    socket.emit("rooms-list", [...rooms.values()]
      .filter(r => !r.private)
      .map(r => ({ code: r.code, count: r.players.size, host: r.players.get(r.hostId)?.name || "Player" })));
  });

  socket.on("join-room", (payload = {}, reply = () => {}) => {
    leaveRoom(socket);
    const requested = String(payload.code || "").toUpperCase().trim();
    let room = requested ? rooms.get(requested) : null;
    if (requested && !room) return reply({ ok: false, error: "Room not found." });
    if (!room) {
      const code = makeCode();
      room = { code, private: !!payload.private, hostId: socket.id, players: new Map() };
      rooms.set(code, room);
    }
    if (room.players.size >= 20) return reply({ ok: false, error: "That room is full (20 players)." });
    const player = {
      id: socket.id, name: cleanName(payload.name),
      x: 2.5 + Math.random() * 2, y: 2.5 + Math.random() * 2,
      angle: Math.random() * Math.PI * 2, score: 0, cosmetics: {}
    };
    room.players.set(socket.id, player);
    socket.join(room.code);
    socket.data.roomCode = room.code;
    reply({ ok: true, code: room.code, playerId: socket.id });
    broadcastRoom(room.code);
  });

  socket.on("move", data => {
    const room = rooms.get(socket.data.roomCode);
    const p = room?.players.get(socket.id);
    if (!p || !data) return;
    const x = Number(data.x), y = Number(data.y), angle = Number(data.angle);
    if (![x, y, angle].every(Number.isFinite)) return;
    p.x = Math.max(0, Math.min(40, x));
    p.y = Math.max(0, Math.min(40, y));
    p.angle = angle;
    socket.to(room.code).emit("player-moved", { id: p.id, x: p.x, y: p.y, angle: p.angle, cosmetics: p.cosmetics || {} });
  });

  socket.on("orb", data => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const x = Number(data?.x), y = Number(data?.y), angle = Number(data?.angle);
    if (![x, y, angle].every(Number.isFinite)) return;
    socket.to(room.code).emit("ghost-orb", {
      id: socket.id, x: Math.max(0, Math.min(40, x)),
      y: Math.max(0, Math.min(40, y)), angle
    });
  });

  socket.on("score", amount => {
    const room = rooms.get(socket.data.roomCode);
    const p = room?.players.get(socket.id);
    if (!p) return;
    const n = Number(amount);
    if (!Number.isFinite(n)) return;
    p.score = Math.max(0, Math.min(999999, p.score + Math.max(0, Math.min(100, Math.floor(n)))));
    broadcastRoom(room.code);
  });


  socket.on("equip-cosmetics", data => {
    const room = rooms.get(socket.data.roomCode);
    const p = room?.players.get(socket.id);
    if (!p || !data || typeof data !== "object") return;
    const allowed = ["fishbowl", "suit", "star"];
    p.cosmetics = Object.fromEntries(allowed.filter(key => data[key] === true).map(key => [key, true]));
    broadcastRoom(room.code);
  });

  socket.on("buy-cosmetic", (id, reply = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    const p = room?.players.get(socket.id);
    const prices = { fishbowl: 180, suit: 240, star: 120 };
    if (!p || !Object.prototype.hasOwnProperty.call(prices, id)) return reply({ ok: false, error: "That item is unavailable." });
    if (p.score < prices[id]) return reply({ ok: false, error: "Not enough arcade tickets." });
    p.score -= prices[id];
    broadcastRoom(room.code);
    reply({ ok: true, score: p.score });
  });

  socket.on("disconnect", () => leaveRoom(socket));
});

server.listen(PORT, "0.0.0.0", () => console.log(`Haunted Arcade listening on ${PORT}`));
