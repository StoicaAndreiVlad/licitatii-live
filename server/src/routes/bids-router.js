// Ofertele unei licitații.
//   POST /api/auctions/:auctionId/bids  — plasare ofertă (doar licitatori)
//   GET  /api/auctions/:auctionId/bids  — istoricul ofertelor (status, afterSeq, sort, page, limit)

import { Router } from "express";
import { Op } from "sequelize";
import { canSeeAuction } from "../auction-view.js";
import { placeBid } from "../bid-service.js";
import { BID_ERROR_STATUS, validateAmount } from "../domain/bid-rules.js";
import { AppError, badRequest, forbidden, notFound } from "../errors.js";
import { requireAuth } from "../middleware/auth.js";
import { BID_STATUSES } from "../models/index.js";
import {
  checkBody,
  checkQuery,
  pageMeta,
  readId,
  readPagination,
  readQueryChoice,
  readQueryInteger,
} from "../validation.js";

export const bidView = (bid) => ({
  id: bid.id,
  auctionId: bid.auctionId,
  amount: bid.amount,
  status: bid.status,
  rejectReason: bid.rejectReason,
  seq: bid.seq,
  createdAt: bid.createdAt,
  bidder: bid.bidder ? { id: bid.bidder.id, displayName: bid.bidder.displayName } : null,
});

const person = (user) => ({ id: user.id, displayName: user.displayName });

export function createBidsRouter({ db, clock, events, jwtSecret }) {
  const router = Router({ mergeParams: true }); // mergeParams: vedem :auctionId din calea părinte

  router.use(requireAuth({ db, jwtSecret }));

  router.post("/", async (req, res) => {
    const auctionId = readId(req.params.auctionId);
    // R5 și R6 se verifică înaintea tranzacției: cererile 403/400 nu iau lock-ul și nu intră în istoric.
    if (req.user.role !== "bidder") throw forbidden("Doar licitatorii pot plasa oferte.");
    const body = checkBody(req.body, ["amount"]);
    const amountCheck = validateAmount(body.amount);
    if (!amountCheck.ok) throw badRequest(amountCheck.message, amountCheck.details);

    const result = await placeBid(db, { auctionId, bidder: req.user, amount: body.amount, clock });
    if (!result.accepted) {
      const { code, message, details } = result.decision;
      throw new AppError(BID_ERROR_STATUS[code], code, message, details);
    }

    // Starea licitației imediat după această ofertă (din tranzacție, nu recitită: între timp
    // ar fi putut fi acceptată deja o altă ofertă).
    const { bid, auction, decision, now } = result;
    const state = {
      id: auction.id,
      status: auction.status,
      currentPrice: bid.amount,
      leader: person(req.user),
      minNextBid: decision.minNextBid,
      version: bid.seq,
      endsAt: auction.endsAt,
    };

    // Evenimentul live pleacă doar după commit și doar pentru ofertele acceptate (RTM-7).
    events.emit("bid:accepted", {
      auctionId: auction.id,
      seq: bid.seq,
      bid: { id: bid.id, amount: bid.amount, bidder: person(req.user), createdAt: bid.createdAt },
      currentPrice: state.currentPrice,
      minNextBid: state.minNextBid,
      leader: state.leader,
      endsAt: state.endsAt,
      serverTime: now.toISOString(),
    });

    res.status(201).json({
      data: {
        bid: { id: bid.id, amount: bid.amount, seq: bid.seq, createdAt: bid.createdAt },
        auction: state,
        serverNow: now.toISOString(),
      },
    });
  });

  router.get("/", async (req, res) => {
    const auctionId = readId(req.params.auctionId);
    const auction = await db.models.Auction.findByPk(auctionId);
    if (!auction || !canSeeAuction(auction, req.user)) throw notFound("Licitația nu există.");

    const query = checkQuery(req.query, ["status", "afterSeq", "sort", "page", "limit"]);
    const pagination = readPagination(query);
    const status = readQueryChoice(query, "status", BID_STATUSES);
    const afterSeq = readQueryInteger(query, "afterSeq", { min: 0, max: 1_000_000_000, defaultValue: undefined });
    const sort = readQueryChoice(query, "sort", ["createdAt", "-createdAt"]) ?? "-createdAt";

    const where = { auctionId };
    if (status) where.status = status;
    // afterSeq: ofertele acceptate de după un anumit seq (completarea istoricului după reconectare).
    if (afterSeq !== undefined) {
      if (status === "REJECTED") throw badRequest("afterSeq se poate folosi doar pentru ofertele acceptate.", { param: "afterSeq" });
      where.status = "ACCEPTED";
      where.seq = { [Op.gt]: afterSeq };
    }
    const direction = sort === "createdAt" ? "ASC" : "DESC";

    const { rows, count } = await db.models.Bid.findAndCountAll({
      where,
      include: [{ association: "bidder", attributes: ["id", "displayName"] }],
      order: [["createdAt", direction], ["id", direction]],
      limit: pagination.limit,
      offset: pagination.offset,
    });
    res.json({ data: rows.map(bidView), meta: pageMeta(pagination, count) });
  });

  return router;
}
