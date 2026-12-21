import http from "node:http";
import { createApp } from "./app.js";
import { systemClock } from "./clock.js";
import { assertProductionConfig, config } from "./config.js";
import { createDatabase } from "./db.js";
import { createRatesService } from "./rates.js";

assertProductionConfig();
if (!config.jwtSecret) {
  console.error("Lipsește JWT_SECRET. Copiați .env.example în .env.");
  process.exit(1);
}

const db = await createDatabase({ storage: config.databaseFile });
// serviciul pentru cursul valutar (simulator sau Frankfurter)
const rates = createRatesService({ provider: config.ratesProvider, baseUrl: config.ratesBaseUrl, clock: systemClock });
const app = createApp({
  db,
  rates,
  jwtSecret: config.jwtSecret,
  secureCookies: config.nodeEnv === "production",
  clientDist: config.nodeEnv === "production" ? config.clientDist : null,
});

// M2: Socket.IO se atașează la același server HTTP; planificatorul pornește aici.
const server = http.createServer(app);

server.listen(config.port, () => {
  console.log(`API pornit pe http://localhost:${config.port} (${config.nodeEnv})`);
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  server.close();
  await db.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
