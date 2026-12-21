// Plasarea unei oferte (pachetul CON, docs/packages/con-concurenta.md §4 și ADR-0002).
//
// Tot ce urmează se întâmplă într-o singură tranzacție SQLite IMMEDIATE (lock de scriere luat la început):
//   1. citește licitația și ora serverului (`now` citit DUPĂ obținerea lock-ului, R3);
//   2. aplică regulile R1–R4 cu funcția pură evaluateBid;
//   3. ofertă respinsă → o salvează ca REJECTED, cu motivul (R12), fără să modifice licitația (I3);
//   4. ofertă validă → UPDATE condiționat pe licitație + INSERT al ofertei ACCEPTED cu seq = noua versiune.
// Dacă orice pas aruncă o eroare, tranzacția este anulată și nu rămâne nimic scris (CON-6).

import { Op, UniqueConstraintError } from "sequelize";
import { evaluateBid } from "./domain/bid-rules.js";
import { conflict, notFound } from "./errors.js";

export async function placeBid(db, { auctionId, bidder, amount, clock, afterAuctionUpdated = async () => {} }) {
  const { Auction, Bid } = db.models;
  try {
    return await db.writeTransaction(async (transaction) => {
      const auction = await Auction.findByPk(auctionId, { transaction });
      // O licitație DRAFT nu există pentru licitatori (aceeași regulă ca la GET /api/auctions/:id).
      if (!auction || auction.status === "DRAFT") throw notFound("Licitația nu există.");

      const now = clock.now();
      const decision = evaluateBid(auction, { bidderId: bidder.id, amount, role: bidder.role }, now);

      if (!decision.ok) {
        const bid = await Bid.create(
          { auctionId, bidderId: bidder.id, amount, status: "REJECTED", rejectReason: decision.code, createdAt: now },
          { transaction },
        );
        return { accepted: false, decision, bid, auction, now };
      }

      // UPDATE condiționat (compare-and-set): se aplică doar dacă licitația este exact cea citită,
      // încă activă și înainte de termen. Cu BEGIN IMMEDIATE condiția este mereu adevărată aici;
      // rămâne ca protecție dacă tranzacția ar fi vreodată schimbată.
      const seq = auction.version + 1;
      const [updated] = await Auction.update(
        { currentPrice: amount, leaderId: bidder.id, version: seq },
        { where: { id: auctionId, version: auction.version, status: "ACTIVE", endsAt: { [Op.gt]: now } }, transaction },
      );
      if (updated === 0) throw conflict("CONCURRENT_UPDATE", "Licitația s-a modificat între timp. Reîncercați.");

      await afterAuctionUpdated({ transaction }); // punct de injectare a unei erori, folosit de testul CON-6

      // createdAt primește explicit `now` (ceasul serverului), nu valoarea implicită a Sequelize (I2).
      const bid = await Bid.create(
        { auctionId, bidderId: bidder.id, amount, status: "ACCEPTED", seq, createdAt: now },
        { transaction },
      );
      return { accepted: true, decision, bid, auction, now };
    });
  } catch (error) {
    // Ultima barieră (I4): indexul unic (auctionId, amount) pentru ofertele acceptate.
    // Tranzacția a fost deja anulată; răspundem 409, nu 500.
    if (error instanceof UniqueConstraintError) {
      throw conflict("BID_TOO_LOW", "Există deja o ofertă acceptată cu această sumă.");
    }
    throw error;
  }
}
