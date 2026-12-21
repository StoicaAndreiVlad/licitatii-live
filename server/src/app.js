import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import path from "node:path";
import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import { systemClock } from "./clock.js";
import { AppError, createErrorHandler, notFound } from "./errors.js";
import { createAuctionsRouter } from "./routes/auctions-router.js";
import { createAuthRouter } from "./routes/auth-router.js";
import { createBidsRouter } from "./routes/bids-router.js";
import { createItemsRouter } from "./routes/items-router.js";
import { createMeRouter } from "./routes/me-router.js";
import { createRatesRouter } from "./routes/rates-router.js";
import { createRatesService } from "./rates.js";

// Creează aplicația Express fără a porni serverul, ca să poată fi testată cu supertest.
// `events` anunță schimbările salvate ale licitațiilor („auction:status”, „bid:accepted”);
// gateway-ul în timp real le ascultă și le trimite clienților.
export function createApp({
  db,
  clock = systemClock,
  clientDist = null,
  logger = console,
  jwtSecret,
  bcryptCost = 12,
  secureCookies = false,
  loginLimit = 10,
  events = new EventEmitter(),
  rates = createRatesService({ provider: "simulator", clock }),
}) {
  const app = express();
  app.disable("x-powered-by");
  // Antete de securitate. upgrade-insecure-requests este oprit: demonstrația rulează pe http://localhost.
  app.use(helmet({ contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } } }));
  app.use(express.json({ limit: "20kb" }));
  app.use(cookieParser());

  // CSRF (docs/architecture.md §8): pe lângă SameSite=Strict, un corp trimis către API trebuie să fie JSON.
  // Un formular HTML de pe alt site nu poate trimite application/json.
  app.use("/api", (req, _res, next) => {
    const hasBody = Number(req.headers["content-length"] ?? 0) > 0 || req.headers["transfer-encoding"] !== undefined;
    if (hasBody && !req.is("application/json")) {
      return next(new AppError(415, "UNSUPPORTED_MEDIA_TYPE", "Corpul cererii trebuie trimis ca JSON."));
    }
    next();
  });

  app.get("/api/health", async (_req, res) => {
    try {
      await db.sequelize.query("SELECT 1");
      res.json({ status: "ok", serverTime: clock.now().toISOString() });
    } catch {
      res.status(503).json({ status: "unavailable", serverTime: clock.now().toISOString() });
    }
  });

  app.use("/api/auth", createAuthRouter({ db, jwtSecret, bcryptCost, secureCookies, loginLimit }));
  app.use("/api/items", createItemsRouter({ db, jwtSecret }));
  // Ruta ofertelor este montată înaintea celei a licitațiilor, ca /api/auctions/:id/bids să ajungă direct aici.
  app.use("/api/auctions/:auctionId/bids", createBidsRouter({ db, clock, events, jwtSecret }));
  app.use("/api/auctions", createAuctionsRouter({ db, clock, events, jwtSecret }));
  app.use("/api/me", createMeRouter({ db, jwtSecret }));
  app.use("/api/rates", createRatesRouter({ db, jwtSecret, rates }));

  app.use("/api", (_req, _res, next) => next(notFound()));

  // În producție, Express servește și SPA-ul construit (aceeași origine, fără CORS).
  if (clientDist && existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.use((req, res, next) => {
      if (req.method !== "GET") return next();
      res.sendFile(path.join(clientDist, "index.html"));
    });
  }

  app.use(createErrorHandler({ logger }));
  return app;
}
