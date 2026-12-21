import { Op } from "sequelize";
import { changeAuctionStatus } from "./auction-status.js";
import { findAuction, statusEvent } from "./auction-view.js";
import { decideOutcome } from "./domain/winner.js";
import { AppError } from "./errors.js";

// planificatorul: la fiecare 250 ms pornește și închide licitațiile după ceasul serverului
export function createScheduler({ db, clock, events, intervalMs = 250, logger = console }) {
  const { Auction, Bid } = db.models;
  let timer = null;
  let running = false;

  // pornește licitațiile programate la care a venit startsAt
  async function startDueAuctions(now) {
    const due = await Auction.findAll({ where: { status: "SCHEDULED", startsAt: { [Op.lte]: now } }, attributes: ["id"] });
    for (const { id } of due) {
      try {
        const { auction, changed } = await changeAuctionStatus(db, { auctionId: id, to: "ACTIVE", actor: "system", now });
        if (changed) events.emit("auction:status", statusEvent(auction, now));
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
      }
    }
  }

  // închide licitațiile active la care a trecut endsAt
  async function endExpiredAuctions(now) {
    const expired = await Auction.findAll({ where: { status: "ACTIVE", endsAt: { [Op.lte]: now } } });
    for (const auction of expired) {
      // luăm ofertele acceptate și aflăm câștigătorul
      const accepted = await Bid.findAll({ where: { auctionId: auction.id, status: "ACCEPTED" }, attributes: ["bidderId", "amount"] });
      const result = decideOutcome(accepted);
      // scriem ENDED doar dacă versiunea e aceeași; dacă între timp a intrat o ofertă, închidem la tick-ul următor
      const [updated] = await Auction.update(
        {
          status: "ENDED",
          outcome: result.outcome,
          endedAt: now,
          leaderId: result.winnerId,
          currentPrice: result.finalPrice,
          version: auction.version + 1,
        },
        { where: { id: auction.id, status: "ACTIVE", version: auction.version } },
      );
      // anunțăm clienții că licitația s-a încheiat
      if (updated === 1) events.emit("auction:status", statusEvent(await findAuction(db, auction.id), now));
    }
  }

  // un singur tick odată: dacă unul încă rulează, îl sărim pe următorul
  async function tick() {
    if (running) return;
    running = true;
    try {
      const now = clock.now();
      await startDueAuctions(now);
      await endExpiredAuctions(now);
    } finally {
      running = false;
    }
  }

  return {
    tick,
    start() {
      timer = setInterval(() => {
        tick().catch((error) => logger.error?.(error));
      }, intervalMs);
    },
    stop() {
      clearInterval(timer);
      timer = null;
    },
  };
}
