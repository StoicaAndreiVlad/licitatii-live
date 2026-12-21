import http from "node:http";
import { io as ioClient } from "socket.io-client";
import { createToken } from "../src/middleware/auth.js";
import { createRealtime } from "../src/realtime.js";
import { createTestApp, silentLogger, TEST_JWT_SECRET } from "./helpers.js";

// pornește un server HTTP cu Socket.IO pe un port liber, pentru teste
export async function startRealtimeServer() {
  const ctx = await createTestApp();
  const httpServer = http.createServer(ctx.app);
  const realtime = createRealtime({
    httpServer, db: ctx.db, clock: ctx.clock, events: ctx.events, jwtSecret: TEST_JWT_SECRET, logger: silentLogger,
  });
  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  return {
    ...ctx,
    baseUrl: `http://127.0.0.1:${httpServer.address().port}`,
    async stop() {
      await realtime.close();
      await ctx.db.cleanup();
    },
  };
}

export const tokenFor = (user) => createToken(user, TEST_JWT_SECRET);

// conectează un client Socket.IO cu cookie-ul token și așteaptă conectarea
export function connectClient(baseUrl, token, options = {}) {
  const socket = ioClient(baseUrl, {
    transports: ["websocket"],
    forceNew: true,
    reconnection: false,
    extraHeaders: token ? { cookie: `token=${token}` } : {},
    ...options,
  });
  return new Promise((resolve, reject) => {
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", (error) => {
      socket.close();
      reject(error);
    });
  });
}

// trimite un eveniment și așteaptă răspunsul (ack)
export const emitWithAck = (socket, event, payload) => socket.timeout(2000).emitWithAck(event, payload);

// așteaptă un singur eveniment; dă eroare dacă nu vine la timp
export function nextEvent(socket, event, ms = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`nu a sosit „${event}” în ${ms} ms`)), ms);
    socket.once(event, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

// strânge într-o listă toate evenimentele primite
export function collect(socket, event) {
  const received = [];
  socket.on(event, (payload) => received.push(payload));
  return received;
}
