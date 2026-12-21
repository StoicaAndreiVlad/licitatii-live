// Aplică în baza de date o tranziție a mașinii de stări (domain/auction-states.js).
// Folosită de ruta PUT /api/auctions/:id/status (organizator) și de planificator (actorul „system”).

import { findAuction } from "./auction-view.js";
import { canTransition } from "./domain/auction-states.js";
import { badRequest, conflict, forbidden, notFound } from "./errors.js";

const MIN_SCHEDULE_DELAY_MS = 30_000; // o programare începe cu cel puțin 30 s în viitor

function transitionError(code, from, to) {
  if (code === "FORBIDDEN") return forbidden(`Nu aveți dreptul să treceți licitația din ${from} în ${to}.`);
  if (code === "AUCTION_HAS_BIDS") return conflict("AUCTION_HAS_BIDS", "O licitație cu oferte acceptate nu poate fi anulată.");
  return conflict("INVALID_TRANSITION", `Tranziția ${from} → ${to} nu este permisă.`, { from, to });
}

// Valorile care se schimbă împreună cu starea. Termenele sunt calculate după ceasul serverului.
function valuesForTransition(auction, to, now, startsAt) {
  const durationMs = auction.durationSec * 1000;
  if (to === "ACTIVE") return { startsAt: now, endsAt: new Date(now.getTime() + durationMs) };
  if (to === "SCHEDULED") return { startsAt, endsAt: new Date(startsAt.getTime() + durationMs) };
  if (to === "DRAFT") return { startsAt: null, endsAt: null };
  return {}; // CANCELLED: doar starea
}

export async function changeAuctionStatus(db, { auctionId, to, actor, now, startsAt = null }) {
  const auction = await db.models.Auction.findByPk(auctionId);
  if (!auction) throw notFound("Licitația nu există.");

  const acceptedBids = await db.models.Bid.count({ where: { auctionId, status: "ACCEPTED" } });
  const check = canTransition(auction.status, to, actor, { hasAcceptedBids: acceptedBids > 0 });
  if (!check.ok) throw transitionError(check.code, auction.status, to);
  // Aceeași tranziție cerută din nou: succes, fără nicio modificare (AC1.6).
  if (check.noop) return { auction: await findAuction(db, auctionId), changed: false };

  if (to === "SCHEDULED" && (!startsAt || startsAt.getTime() < now.getTime() + MIN_SCHEDULE_DELAY_MS)) {
    throw badRequest("startsAt trebuie să fie cu cel puțin 30 de secunde în viitor.", { field: "startsAt" });
  }

  // UPDATE condiționat (compare-and-set) pe status și version: dacă între citire și scriere s-a acceptat
  // o ofertă sau s-a schimbat starea, rândul nu mai corespunde și nu se modifică nimic.
  // Fiecare tranziție incrementează version, iar noua valoare devine seq-ul evenimentului (R11).
  const [updated] = await db.models.Auction.update(
    { status: to, version: auction.version + 1, ...valuesForTransition(auction, to, now, startsAt) },
    { where: { id: auction.id, status: auction.status, version: auction.version } },
  );
  if (updated === 0) {
    throw conflict("CONCURRENT_UPDATE", "Licitația a fost modificată între timp. Reîncercați.");
  }
  return { auction: await findAuction(db, auctionId), changed: true };
}
