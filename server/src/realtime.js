import { Server } from "socket.io";
import { auctionView, canSeeAuction, findAuction } from "./auction-view.js";
import { findUserByToken, TOKEN_COOKIE } from "./middleware/auth.js";

// scoate valoarea unui cookie din antetul cererii
export function readCookie(header, name) {
  for (const part of (header ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

// starea licitației la un moment dat, în forma așteptată de reducerul din client
export function snapshotEvent(auction, now) {
  return { type: "snapshot", ...auctionView(auction), serverTime: now.toISOString() };
}

// gateway-ul Socket.IO: se atașează la serverul HTTP și anunță clienții de schimbări
export function createRealtime({ httpServer, db, clock, events, jwtSecret, logger = console }) {
  const io = new Server(httpServer, { serveClient: false });

  // la conectare verificăm tokenul din cookie; fără token valid refuzăm conexiunea
  io.use(async (socket, next) => {
    try {
      const token = readCookie(socket.handshake.headers.cookie, TOKEN_COOKIE);
      const user = await findUserByToken(token, { db, jwtSecret });
      if (!user) return next(new Error("UNAUTHENTICATED"));
      socket.data.user = { id: user.id, role: user.role, displayName: user.displayName };
      next();
    } catch (error) {
      logger.error?.(error);
      next(new Error("INTERNAL_ERROR"));
    }
  });

  io.on("connection", (socket) => {
    // clientul intră în camera unei licitații și primește starea ei curentă
    socket.on("auction:join", async (payload, ack) => {
      const reply = typeof ack === "function" ? ack : () => {};
      try {
        const auctionId = Number(payload?.auctionId);
        if (!Number.isInteger(auctionId) || auctionId < 1) return reply({ ok: false, error: { code: "VALIDATION_ERROR" } });
        const auction = await findAuction(db, auctionId);
        if (!auction || !canSeeAuction(auction, socket.data.user)) return reply({ ok: false, error: { code: "NOT_FOUND" } });
        socket.join(`auction:${auctionId}`);
        reply({ ok: true, snapshot: snapshotEvent(auction, clock.now()) });
      } catch (error) {
        logger.error?.(error);
        reply({ ok: false, error: { code: "INTERNAL_ERROR" } });
      }
    });

    // clientul iese din camera licitației
    socket.on("auction:leave", (payload) => {
      socket.leave(`auction:${Number(payload?.auctionId)}`);
    });

    // lobby = camera cu lista de licitații
    socket.on("lobby:join", (...args) => {
      socket.join("lobby");
      const ack = args.at(-1);
      if (typeof ack === "function") ack({ ok: true });
    });
  });

  // varianta scurtă a evenimentului, trimisă în lobby
  const lobbyUpdate = (event, status) => ({
    auctionId: event.auctionId,
    seq: event.seq,
    status,
    currentPrice: event.currentPrice,
    endsAt: event.endsAt,
  });

  // ofertă acceptată: anunțăm camera licitației și lobby-ul
  function onBidAccepted(event) {
    io.to(`auction:${event.auctionId}`).emit("bid:accepted", event);
    io.to("lobby").emit("lobby:auction", lobbyUpdate(event, "ACTIVE"));
  }

  // schimbare de stare: anunțăm camera, iar în lobby doar licitațiile care nu sunt DRAFT
  function onAuctionStatus(event) {
    io.to(`auction:${event.auctionId}`).emit("auction:status", event);
    if (event.status !== "DRAFT") io.to("lobby").emit("lobby:auction", lobbyUpdate(event, event.status));
  }

  // ascultăm evenimentele interne; clientul nu poate trimite oferte pe socket, doar prin REST
  events.on("bid:accepted", onBidAccepted);
  events.on("auction:status", onAuctionStatus);

  return {
    io,
    close() {
      events.off("bid:accepted", onBidAccepted);
      events.off("auction:status", onAuctionStatus);
      return new Promise((resolve) => {
        io.close(() => resolve());
      });
    },
  };
}
