// Licitațiile: catalog pentru toți utilizatorii autentificați, administrare doar pentru organizator.
//   GET /api/auctions, GET /api/auctions/:id, POST /api/auctions, PATCH /api/auctions/:id

import { Router } from "express";
import { UniqueConstraintError } from "sequelize";
import { buildAuctionQuery } from "../auction-query.js";
import { auctionView, canSeeAuction, findAuction } from "../auction-view.js";
import { badRequest, conflict, notFound } from "../errors.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { MAX_AMOUNT, MAX_DURATION_SEC, MIN_DURATION_SEC } from "../models/index.js";
import { checkBody, pageMeta, readId, readInteger } from "../validation.js";

const PARAMETER_FIELDS = ["startPrice", "minIncrement", "durationSec"];

// Parametrii unei licitații (AC1.2): sume întregi pozitive și durată între 30 s și 7 zile.
function readAuctionParameters(body, { partial }) {
  const values = {};
  const limits = {
    startPrice: { min: 1, max: MAX_AMOUNT },
    minIncrement: { min: 1, max: MAX_AMOUNT },
    durationSec: { min: MIN_DURATION_SEC, max: MAX_DURATION_SEC },
  };
  for (const field of PARAMETER_FIELDS) {
    if (!partial || body[field] !== undefined) {
      values[field] = readInteger(body[field], field, limits[field]);
    }
  }
  return values;
}

export function createAuctionsRouter({ db, clock, jwtSecret }) {
  const router = Router();
  const onlyAdmin = requireRole("admin");

  router.use(requireAuth({ db, jwtSecret }));

  router.get("/", async (req, res) => {
    const { options, pagination } = buildAuctionQuery(req.query, req.user);
    const { rows, count } = await db.models.Auction.findAndCountAll(options);
    res.json({ data: rows.map(auctionView), meta: pageMeta(pagination, count) });
  });

  router.get("/:id", async (req, res) => {
    const auction = await findAuction(db, readId(req.params.id));
    // Pentru un licitator, o licitație DRAFT „nu există” (404, nu 403), ca să nu-i confirmăm existența.
    if (!auction || !canSeeAuction(auction, req.user)) throw notFound("Licitația nu există.");
    res.json({ data: { auction: auctionView(auction), serverNow: clock.now().toISOString() } });
  });

  router.post("/", onlyAdmin, async (req, res) => {
    const body = checkBody(req.body, ["itemId", ...PARAMETER_FIELDS]);
    const itemId = readInteger(body.itemId, "itemId", { min: 1, max: Number.MAX_SAFE_INTEGER });
    const values = readAuctionParameters(body, { partial: false });

    const item = await db.models.Item.findByPk(itemId);
    if (!item) throw notFound("Obiectul nu există.");

    let auction;
    try {
      auction = await db.models.Auction.create({ ...values, itemId, createdById: req.user.id, status: "DRAFT" });
    } catch (error) {
      // I7: indexul unic parțial din DB permite o singură licitație nefinalizată per obiect.
      if (error instanceof UniqueConstraintError) {
        throw conflict("ITEM_HAS_OPEN_AUCTION", "Obiectul are deja o licitație nefinalizată.");
      }
      throw error;
    }
    const created = await findAuction(db, auction.id);
    res.status(201).location(`/api/auctions/${auction.id}`).json({ data: { auction: auctionView(created) } });
  });

  // R8: parametrii se modifică doar cât timp licitația este DRAFT.
  router.patch("/:id", onlyAdmin, async (req, res) => {
    const id = readId(req.params.id);
    const body = checkBody(req.body, PARAMETER_FIELDS);
    const values = readAuctionParameters(body, { partial: true });
    if (Object.keys(values).length === 0) throw badRequest("Trimiteți cel puțin un parametru de modificat.");

    const auction = await db.models.Auction.findByPk(id);
    if (!auction) throw notFound("Licitația nu există.");
    // UPDATE ... WHERE status = 'DRAFT': dacă între timp licitația a fost pornită, nu se modifică nimic.
    const [updated] = await db.models.Auction.update(values, { where: { id, status: "DRAFT" } });
    if (updated === 0) {
      throw conflict("AUCTION_NOT_EDITABLE", "Parametrii se pot modifica doar pentru o licitație DRAFT.", { status: auction.status });
    }
    res.json({ data: { auction: auctionView(await findAuction(db, id)) } });
  });

  return router;
}
