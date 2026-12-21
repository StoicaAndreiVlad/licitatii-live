// Verifică invariantele I1–I7 direct în baza de date configurată în .env (DATABASE_FILE).
// Se rulează după seed, după demonstrații și după fiecare test de încărcare:
//   npm run verify
// Cod de ieșire 0 = totul este în regulă; 1 = cel puțin o invariantă este încălcată.

import { config } from "../server/src/config.js";
import { createDatabase } from "../server/src/db.js";
import { checkInvariants } from "../server/src/invariants.js";

const db = await createDatabase({ storage: config.databaseFile });
const { Auction, Bid } = db.models;
const summary = {
  database: config.databaseFile,
  auctions: await Auction.count(),
  acceptedBids: await Bid.count({ where: { status: "ACCEPTED" } }),
  rejectedBids: await Bid.count({ where: { status: "REJECTED" } }),
};
const violations = await checkInvariants(db.models);
await db.close();

console.log("Verificare invariante:", summary);
if (violations.length > 0) {
  console.error(`Invariante încălcate (${violations.length}):`);
  for (const violation of violations) console.error(` - ${violation}`);
  process.exit(1);
}
console.log("Invariantele I1–I7 sunt respectate.");
