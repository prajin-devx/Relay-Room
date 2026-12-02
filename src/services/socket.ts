import { io, type Socket } from 'socket.io-client';

const configuredUrl = (import.meta.env.VITE_SOCKET_URL as string | undefined)?.trim();
const socketUrl = configuredUrl ? configuredUrl.replace(/\/+$/, '') : null;

/**
 * Connect to the RelayRoom Socket.IO server.
 *
 * In production the static frontend is hosted on Vercel while the realtime
 * server runs on Railway, so the two origins differ. VITE_SOCKET_URL points at
 * the Railway origin; when it is absent (local development) we fall back to the
 * same origin that served the page.
 */
export function createRelaySocket(token: string): Socket {
  const options = {
    auth: { token },
    transports: ['websocket', 'polling'] as ('websocket' | 'polling')[],
  };

  return socketUrl ? io(socketUrl, options) : io(options);
}
