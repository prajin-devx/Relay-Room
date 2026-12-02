# RelayRoom

End-to-end encrypted collaboration workspace with WebRTC video, screen sharing,
an encrypted whiteboard, E2EE chat, and an encrypted project asset vault.

## Live deployment

- **Frontend (Vercel):** https://relayroom-five.vercel.app
- **Realtime API + Socket.IO (Railway):** https://relayroom-production-265b06b3.up.railway.app

Demo accounts (password `DemoPass!2026`):

- `alex@relayroom.io`
- `maya@relayroom.io`
- `devon@relayroom.io`

Seeded rooms `ARCH-402` and `SEC-108` unlock automatically with the demo
passphrase `relay-demo-key`. Append `?autostart=1` to the frontend URL to sign in
as Alex automatically.

## Architecture

- The Vercel project builds the Vite frontend and proxies `/api/*` to Railway
  through `vercel.json`.
- Socket.IO connects directly to the Railway origin (`VITE_SOCKET_URL`) because
  Vercel rewrites do not upgrade WebSocket connections.
- Railway runs `server.ts` on Node 24 and serves the built `dist` directory.
- User data, encrypted assets, chat, and whiteboard history persist in
  `/app/.data` on a Railway volume. The store seeds demo users and rooms on the
  first boot.

## Environment variables

Frontend (Vercel, build time):

- `VITE_SOCKET_URL` — public Railway origin used for Socket.IO, for example
  `https://relayroom-production-265b06b3.up.railway.app`.

Server (Railway):

- `SESSION_SECRET` — random secret used to sign session tokens.
- `CLIENT_ORIGIN` — comma-separated browser origins allowed by Socket.IO CORS.
- `SERVE_STATIC` — set to `1` to serve the built `dist` directory.
- `NIXPACKS_NODE_VERSION` — `24` so the TypeScript server runs natively.
- `NPM_CONFIG_LEGACY_PEER_DEPS` — `true` for the Vite 8 / esbuild peer range.

## Run locally

1. Install dependencies: `npm install --legacy-peer-deps`
2. Start the development server: `npm run dev`
3. Open `http://localhost:3000`

In local development Socket.IO and the API use the same origin. Set
`VITE_SOCKET_URL` only when the frontend is served from a different host.

## Build

`npm run build` outputs the static frontend to `dist`. With
`SERVE_STATIC=1`, `npm start` serves the API, Socket.IO server, and built
frontend from a single process.
