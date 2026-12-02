# RelayRoom

> An end-to-end encrypted (E2EE) collaboration workspace built with **React**, **TypeScript**, **Express**, **Socket.IO**, and **WebRTC**.

[![Live Demo](https://img.shields.io/badge/Live%20Demo-Vercel-000000?logo=vercel&logoColor=white)](https://relayroom-five.vercel.app)
[![Backend](https://img.shields.io/badge/Backend-Railway-0B0D0E?logo=railway&logoColor=white)](https://relayroom-production-265b06b3.up.railway.app)
[![E2EE](https://img.shields.io/badge/Security-E2EE%20AES--256--GCM-16a34a)](#security-notes)
[![WebRTC](https://img.shields.io/badge/Media-WebRTC-333333?logo=webrtc&logoColor=white)](https://webrtc.org/)
[![Socket.IO](https://img.shields.io/badge/Realtime-Socket.IO-010101?logo=socketdotio&logoColor=white)](https://socket.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-4f46e5.svg)](./LICENSE)

RelayRoom combines secure real-time chat, collaborative whiteboarding, peer-to-peer media, and an encrypted asset vault into one deployed collaboration product.

**Live Demo:** [relayroom-five.vercel.app](https://relayroom-five.vercel.app) · **Backend / Socket.IO:** [relayroom-production-265b06b3.up.railway.app](https://relayroom-production-265b06b3.up.railway.app) · **Repo:** [prajin-devx/Relay-Room](https://github.com/prajin-devx/Relay-Room)

> **Demo accounts** (password: `DemoPass!2026`): `alex@relayroom.io`, `maya@relayroom.io`, `devon@relayroom.io`  
> Seeded rooms: `ARCH-402`, `SEC-108` (passphrase: `relay-demo-key`) · Quick start: append `?autostart=1`

## Screenshots

| Collaboration Workspace | Whiteboard / Collaboration |
|---|---|
| ![RelayRoom Workspace](docs/screenshots/workspace.jpg) | ![RelayRoom Whiteboard](docs/screenshots/whiteboard.jpg) |

## Highlights

- **End-to-end encrypted chat** — messages are encrypted client-side with AES-256-GCM before being relayed/stored.
- **Collaborative whiteboard** — real-time drawing, shapes, text, eraser, undo/redo, and remote cursors with encrypted op sync.
- **WebRTC media collaboration** — peer-to-peer camera, microphone, and screen sharing with Socket.IO signaling and DTLS-SRTP transport.
- **Encrypted asset vault** — client-side file encryption, SHA-256 integrity checks, encrypted blob storage, and room-key-gated previews/downloads.
- **Room key security model** — 256-bit generated keys or passphrase-derived keys (PBKDF2-SHA256), fingerprint verification, and invite/share flows.
- **Authenticated realtime** — signed session tokens, protected REST endpoints, authenticated Socket.IO handshake, presence, and rate-limited auth.
- **Resilient UX** — session restore, tab-scoped room key persistence, reconnection-aware socket flow, and graceful media fallbacks.

## Tech Stack

| Layer | Technology | Purpose |
|---|---|---|
| Frontend | React 19, Vite 8, TypeScript, Tailwind CSS 4 | Responsive SPA, collaboration UI, stateful room experience |
| Realtime | Socket.IO (client/server) | Authenticated room channels, signaling, chat/whiteboard/presence sync |
| Media | WebRTC (mesh), DTLS-SRTP | Peer-to-peer audio/video/screen sharing |
| Cryptography | WebCrypto (AES-256-GCM, PBKDF2-SHA256, SHA-256) | E2EE for chat, whiteboard ops, and files; integrity verification |
| Backend | Node.js, Express 4, Socket.IO | REST API, auth, encrypted blob/metadata handling, realtime relay |
| Deployment | Vercel + Railway | Static frontend + persistent realtime backend and volume storage |

## Architecture

```text
Browser A / Browser B (React SPA on Vercel)
        │
        ├── REST /api/* ─────────────► Express API (Railway)
        │                               ├── Auth / session tokens
        │                               ├── Encrypted asset metadata + blobs
        │                               └── Persistent .data volume
        │
        ├── Socket.IO (direct WSS) ───► Realtime relay (Railway)
        │                               ├── E2EE chat envelopes
        │                               ├── Whiteboard ops/cursors/presence
        │                               └── WebRTC signaling (offer/answer/ICE)
        │
        └── WebRTC Peer Connection ───► P2P media (DTLS-SRTP)
                                        ├── Camera/mic streams
                                        └── Screen sharing
```

### Backend Process

1. **Authentication & sessions** — Express issues signed session tokens; REST routes and Socket.IO handshakes require valid auth.
2. **Client-side encryption** — chat, whiteboard operations, and files are encrypted in the browser using AES-256-GCM before leaving the client.
3. **Encrypted asset pipeline** — files are encrypted client-side, uploaded as encrypted blobs, integrity-checked with SHA-256, and decrypted only after room-key unlock in the browser.
4. **Realtime relay** — Socket.IO relays encrypted envelopes, whiteboard ops, cursor/presence updates, and WebRTC signaling between room participants.
5. **WebRTC signaling/fallback** — peers establish P2P media over WebRTC; when P2P is constrained, the app can use encrypted socket-based fallback paths for collaboration continuity.
6. **Persistence** — Railway volume stores app data and encrypted asset blobs; demo users/rooms can be seeded on first boot.

## Getting Started

### Prerequisites

- **Node.js 20+** (recommended)
- **npm**

### Installation

```bash
git clone https://github.com/prajin-devx/Relay-Room.git
cd Relay-Room
npm install
```

### Environment Variables

Copy `.env.example` and configure:

```bash
cp .env.example .env
```

Key variables:

```env
# Optional AI key (only if using AI-assisted features)
GEMINI_API_KEY="MY_GEMINI_API_KEY"

# Public app URL
APP_URL="MY_APP_URL"

# Frontend: Railway Socket.IO origin for split frontend/backend deployments
VITE_SOCKET_URL=""

# Server: comma-separated browser origins allowed for Socket.IO
CLIENT_ORIGIN=""

# Serve production build from dist (set to 1 in production)
SERVE_STATIC="0"

# Secret used to sign session tokens (use a long random value in production)
SESSION_SECRET=""
```

### Run Locally

```bash
# Development
npm run dev

# Type check
npm run lint

# Build frontend
npm run build

# Start server
npm start
```

## Project Structure

```text
.
├── src/
│   ├── components/       # UI panels (chat, whiteboard, media, assets, etc.)
│   ├── services/         # API/socket/room key services
│   ├── utils/            # Crypto, whiteboard, helpers
│   ├── types/            # Shared collaboration types
│   ├── App.tsx           # Main app shell and room flow
│   └── main.tsx          # Frontend entry
├── server/               # Server-side helpers/modules
├── docs/
│   └── screenshots/      # README screenshots
├── server.ts             # Express + Socket.IO server
├── vercel.json           # Vercel rewrites/build config
├── .env.example
└── package.json
```

## Available Scripts

| Command | Description |
|---|---|
| `npm run dev` | Run development server (`tsx server.ts`) |
| `npm run build` | Build the frontend with Vite |
| `npm run start` | Start the server (`node server.ts`) |
| `npm run preview` | Preview production frontend build |
| `npm run lint` | Run TypeScript type checking |

## Deployment

- **Frontend:** [Vercel](https://vercel.com) — builds Vite frontend and proxies `/api/*` to Railway via `vercel.json`.
- **Backend / Realtime:** [Railway](https://railway.app) — runs Express + Socket.IO; persistent data on a mounted volume.
- **Split connection model:** REST goes through Vercel rewrite/proxy; Socket.IO connects directly to Railway using `VITE_SOCKET_URL`.

## Security Notes

- Sensitive collaboration content is encrypted client-side (E2EE model).
- The server relays/stores encrypted payloads and metadata, not plaintext message/file/whiteboard content.
- Use strong `SESSION_SECRET` and strict `CLIENT_ORIGIN` in production.

## Author

**Shanmuga Prajin R**  
Internship Project — Task 3 (RelayRoom)

- GitHub: [@prajin-devx](https://github.com/prajin-devx)
- Project: [RelayRoom](https://github.com/prajin-devx/Relay-Room)

## License

This project is licensed under the [MIT License](./LICENSE).
