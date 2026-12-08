# Haunted Arcade

A spooky browser arcade with a first-person maze-style lobby, multiplayer rooms, and quick cabinet minigames.

## Features
- Public and private rooms, up to 20 players per room
- Custom player names and live player movement
- Four playable cabinets: Wisp Whacker, Memory Crypt, Maze Runner, and Phantom Reflex
- Cartoon spectral-orb effects
- Responsive browser controls

## Run locally
Requires Node.js 20 or newer.

```bash
npm install
npm start
```

Open http://localhost:3000.

## Deploy on Render
Create a **Node Web Service** from this GitHub repository.
- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/health`
- No environment variables are required.

Use a free instance if one is offered and suitable for your account.

## Prototype notes
Rooms are stored in server memory and disappear when the server restarts. This is an early multiplayer prototype, not a production-hardened game. The server validates basic room and movement inputs, but it does not yet have persistent accounts, moderation tools, or durable score storage.
