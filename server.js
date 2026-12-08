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
    id: p.id, name: p.name, x: p.x, y: p.y, angle: p.angle, score: p.score,
    cosmetics: p.cosmetics || {}, ownedCosmetics: p.ownedCosmetics || [], isOwner: !!p.isOwner, moving: !!p.moving, ownedEmotes: p.ownedEmotes || ["wave","ghost","silly"]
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
  if (room.hostId === socket.id) {
    room.hostId = room.players.keys().next().value || null;
    const nextHost = room.hostId;
    if (nextHost) io.to(nextHost).emit("room-image-review", [...room.pendingImages.values()].map(({id,name,image})=>({id,name,image})));
  }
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
      room = { code, private: !!payload.private, hostId: socket.id, players: new Map(), messages: [], pendingImages: new Map(), chatRate: new Map() };
      rooms.set(code, room);
    }
    if (room.players.size >= 20) return reply({ ok: false, error: "That room is full (20 players)." });
    // Spawn only on clear floor tiles, away from the surrounding walls.
    const spawnPoints = [
      { x: 10.5, y: 10.5 }, { x: 12.5, y: 10.5 },
      { x: 9.5, y: 11.5 }, { x: 13.5, y: 11.5 },
      { x: 9.5, y: 6.5 }, { x: 13.5, y: 6.5 },
      { x: 10.5, y: 6.5 }, { x: 12.5, y: 6.5 }
    ];
    const spawn = spawnPoints
      .map(point => ({ ...point, crowd: [...room.players.values()].filter(other =>
        Math.hypot(other.x - point.x, other.y - point.y) < 1.1).length }))
      .sort((a, b) => a.crowd - b.crowd)[0];
    const player = {
      id: socket.id, name: cleanName(payload.name),
      x: spawn.x, y: spawn.y, angle: -Math.PI / 2, score: 0,
      cosmetics: {}, ownedCosmetics: [], ownedEmotes: ["wave","ghost","silly"], isOwner: false, moving: false
    };
    room.players.set(socket.id, player);
    socket.join(room.code);
    socket.data.roomCode = room.code;
    reply({ ok: true, code: room.code, playerId: socket.id, player: {
      x: player.x, y: player.y, angle: player.angle,
      score: player.score, cosmetics: player.cosmetics,
      ownedCosmetics: player.ownedCosmetics, isOwner: player.isOwner
    } });
    broadcastRoom(room.code);
    socket.emit("room-chat-history", room.messages);
    if (room.hostId === socket.id) socket.emit("room-image-review", [...room.pendingImages.values()].map(({id,name,image})=>({id,name,image})));
  });

  socket.on("room-chat", (payload = {}) => {
    const room = rooms.get(socket.data.roomCode), p = room?.players.get(socket.id);
    if (!room || !p) return;
    const now = Date.now(), prior = room.chatRate.get(socket.id) || [];
    const recent = prior.filter(t => now - t < 8000);
    if (recent.length >= 8) return socket.emit("room-chat-message", {name:"System",text:"Please slow down before sending another message."});
    recent.push(now); room.chatRate.set(socket.id,recent);
    const message = {kind:"text",name:p.name,text:String(payload.text || "").replace(/[\u0000-\u001f]/g," ").slice(0,400),at:now};
    if (!message.text.trim()) return;
    room.messages.push(message); if(room.messages.length>100) room.messages.shift();
    io.to(room.code).emit("room-chat-message",message);
  });

  const emotePrices = { laugh: 80, party: 120, heart: 100, sparkle: 140, dance: 180, clap: 70 };
  socket.on("buy-emote", (id, reply = () => {}) => {
    const room = rooms.get(socket.data.roomCode), p = room?.players.get(socket.id);
    if (!room || !p || !Object.prototype.hasOwnProperty.call(emotePrices,id)) return reply({ok:false,error:"That emote is unavailable."});
    p.ownedEmotes = p.ownedEmotes || ["wave","ghost","silly"];
    if (p.ownedEmotes.includes(id)) return reply({ok:true,ownedEmotes:p.ownedEmotes,score:p.score,alreadyOwned:true});
    if (p.score < emotePrices[id]) return reply({ok:false,error:"Not enough arcade tickets."});
    p.score -= emotePrices[id]; p.ownedEmotes.push(id); broadcastRoom(room.code);
    reply({ok:true,ownedEmotes:p.ownedEmotes,score:p.score});
  });

  socket.on("room-emote", (payload = {}) => {
    const room = rooms.get(socket.data.roomCode), p = room?.players.get(socket.id);
    const allowed = {wave:["👋","wave"],ghost:["👻","ghost"],laugh:["😂","laugh"],party:["🎉","party"],heart:["💖","heart"],silly:["🤪","silly"],sparkle:["✨","sparkle"],dance:["💃","dance"],clap:["👏","clap"]};
    const entry = allowed[payload?.emote];
    if (!room || !p || !entry || !(p.ownedEmotes || ["wave","ghost","silly"]).includes(payload.emote)) return;
    const message = {kind:"emote",name:p.name,emote:entry[0],at:Date.now()};
    room.messages.push(message); if(room.messages.length>100) room.messages.shift();
    io.to(room.code).emit("room-chat-message",message);
  });

  socket.on("room-image-submit", (payload = {}) => {
    const room = rooms.get(socket.data.roomCode), p = room?.players.get(socket.id);
    if (!room || !p || typeof payload.image !== "string") return;
    const image = payload.image;
    if (room.pendingImages.size >= 12) return socket.emit("room-image-result",{ok:false,error:"The host review queue is full."});
    if (image.length > 400000 || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(image)) return socket.emit("room-image-result",{ok:false,error:"Unsupported or oversized image."});
    const id = crypto.randomBytes(8).toString("hex");
    room.pendingImages.set(id,{id,name:p.name,image,from:socket.id,at:Date.now()});
    socket.emit("room-image-pending");
    const host = room.players.get(room.hostId);
    if (host) io.to(host.id).emit("room-image-review",[...room.pendingImages.values()].map(({id,name,image})=>({id,name,image})));
  });

  socket.on("room-image-moderate", (payload = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id || typeof payload.id !== "string") return;
    const item = room.pendingImages.get(payload.id); if (!item) return;
    room.pendingImages.delete(payload.id);
    if (payload.approve === true) {
      const message = {kind:"image",name:item.name,image:item.image,at:Date.now()};
      room.messages.push(message); if(room.messages.length>100) room.messages.shift();
      io.to(room.code).emit("room-chat-message",message);
    }
    socket.emit("room-image-result",{ok:payload.approve===true});
    socket.emit("room-image-review",[...room.pendingImages.values()].map(({id,name,image})=>({id,name,image})));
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
    p.moving = !!data.moving;
    socket.to(room.code).emit("player-moved", { id: p.id, x: p.x, y: p.y, angle: p.angle, moving: p.moving, cosmetics: p.cosmetics || {} });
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


  const cosmeticPrices = { fishbowl: 180, suit: 240, star: 120 };
  const cosmeticIds = Object.keys(cosmeticPrices);

  socket.on("redeem-owner-code", (code, reply = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    const p = room?.players.get(socket.id);
    if (!p) return reply({ ok: false, error: "Join a room first." });
    if (String(code || "").trim() !== "owner*") {
      return reply({ ok: false, error: "That code isn't recognized." });
    }
    p.isOwner = true;
    p.ownedCosmetics = [...cosmeticIds];
    p.cosmetics = { ...p.cosmetics, fishbowl: true, suit: true };
    broadcastRoom(room.code);
    reply({
      ok: true, score: p.score, isOwner: true,
      ownedCosmetics: p.ownedCosmetics, cosmetics: p.cosmetics
    });
  });

  socket.on("equip-cosmetics", (data, reply = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    const p = room?.players.get(socket.id);
    if (!p || !data || typeof data !== "object") {
      return reply({ ok: false, error: "Could not update your outfit." });
    }
    p.cosmetics = Object.fromEntries(
      cosmeticIds.filter(key => p.ownedCosmetics.includes(key) && data[key] === true)
        .map(key => [key, true])
    );
    broadcastRoom(room.code);
    reply({ ok: true, cosmetics: p.cosmetics, ownedCosmetics: p.ownedCosmetics });
  });

  socket.on("buy-cosmetic", (id, reply = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    const p = room?.players.get(socket.id);
    if (!p || !Object.prototype.hasOwnProperty.call(cosmeticPrices, id)) {
      return reply({ ok: false, error: "That item is unavailable." });
    }
    if (p.ownedCosmetics.includes(id)) {
      return reply({ ok: true, score: p.score, ownedCosmetics: p.ownedCosmetics, alreadyOwned: true });
    }
    if (!p.isOwner && p.score < cosmeticPrices[id]) {
      return reply({ ok: false, error: "Not enough arcade tickets." });
    }
    if (!p.isOwner) p.score -= cosmeticPrices[id];
    p.ownedCosmetics.push(id);
    broadcastRoom(room.code);
    reply({ ok: true, score: p.score, ownedCosmetics: p.ownedCosmetics, free: !!p.isOwner });
  });

  socket.on("disconnect", () => leaveRoom(socket));
});

server.listen(PORT, "0.0.0.0", () => console.log(`Haunted Arcade listening on ${PORT}`));
