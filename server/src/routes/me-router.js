// Datele proprii ale licitatorului. Identitatea vine din token (req.user), niciodată din URL,
// deci un licitator nu poate cere ofertele altcuiva.
//   GET /api/me/bids — ofertele mele (status, page, limit)
//   GET /api/me/wins — licitațiile câștigate (page, limit)

import { Router } from "express";
import { AUCTION_INCLUDE, auctionView } from "../auction-view.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { BID_STATUSES } from "../models/index.js";
import { checkQuery, pageMeta, readPagination, readQueryChoice } from "../validation.js";

export function createMeRouter({ db, jwtSecret }) {
  const router = Router();

  router.use(requireAuth({ db, jwtSecret }), requireRole("bidder"));

  router.get("/bids", async (req, res) => {
    const query = checkQuery(req.query, ["status", "page", "limit"]);
    const pagination = readPagination(query);
    const status = readQueryChoice(query, "status", BID_STATUSES);

    const where = { bidderId: req.user.id };
    if (status) where.status = status;
    const { rows, count } = await db.models.Bid.findAndCountAll({
      where,
      include: [{
        association: "auction",
        attributes: ["id", "status", "currentPrice", "leaderId", "endsAt"],
        include: [{ association: "item", attributes: ["id", "title"] }],
      }],
      order: [["createdAt", "DESC"], ["id", "DESC"]],
      limit: pagination.limit,
      offset: pagination.offset,
    });

    const data = rows.map((bid) => ({
      id: bid.id,
      amount: bid.amount,
      status: bid.status,
      rejectReason: bid.rejectReason,
      seq: bid.seq,
      createdAt: bid.createdAt,
      auction: {
        id: bid.auction.id,
        title: bid.auction.item.title,
        status: bid.auction.status,
        currentPrice: bid.auction.currentPrice,
        endsAt: bid.auction.endsAt,
        iAmLeading: bid.auction.leaderId === req.user.id,
      },
    }));
    res.json({ data, meta: pageMeta(pagination, count) });
  });

  // Câștigate = licitații încheiate cu outcome SOLD al căror lider final sunt eu (R10).
  router.get("/wins", async (req, res) => {
    const query = checkQuery(req.query, ["page", "limit"]);
    const pagination = readPagination(query);
    const { rows, count } = await db.models.Auction.findAndCountAll({
      where: { status: "ENDED", outcome: "SOLD", leaderId: req.user.id },
      include: AUCTION_INCLUDE,
      order: [["endedAt", "DESC"], ["id", "DESC"]],
      limit: pagination.limit,
      offset: pagination.offset,
    });
    res.json({ data: rows.map(auctionView), meta: pageMeta(pagination, count) });
  });

  return router;
}
