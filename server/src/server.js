import { EventEmitter } from "node:events";
import http from "node:http";
import { createApp } from "./app.js";
import { systemClock } from "./clock.js";
import { assertProductionConfig, config } from "./config.js";
import { createDatabase } from "./db.js";
import { createRatesService } from "./rates.js";
import { createRealtime } from "./realtime.js";
import { createScheduler } from "./scheduler.js";

assertProductionConfig();
if (!config.jwtSecret) {
  console.error("Lipsește JWT_SECRET. Copiați .env.example în .env.");
  process.exit(1);
}

const db = await createDatabase({ storage: config.databaseFile });
// magistrala de evenimente folosită de rute, planificator și Socket.IO
const events = new EventEmitter();
// serviciul pentru cursul valutar (simulator sau Frankfurter)
const rates = createRatesService({ provider: config.ratesProvider, baseUrl: config.ratesBaseUrl, clock: systemClock });
const app = createApp({
  db,
  events,
  rates,
  jwtSecret: config.jwtSecret,
  secureCookies: config.nodeEnv === "production",
  clientDist: config.nodeEnv === "production" ? config.clientDist : null,
});

const server = http.createServer(app);
// Socket.IO pe același server HTTP, cu același cookie ca API-ul
const realtime = createRealtime({ httpServer: server, db, clock: systemClock, events, jwtSecret: config.jwtSecret });

// planificatorul pornește; primul tick închide licitațiile expirate cât timp serverul a fost oprit
const scheduler = createScheduler({ db, clock: systemClock, events });
await scheduler.tick();
scheduler.start();

server.listen(config.port, () => {
  console.log(`API pornit pe http://localhost:${config.port} (${config.nodeEnv})`);
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  scheduler.stop();
  await realtime.close(); // închide și serverul HTTP
  await db.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
