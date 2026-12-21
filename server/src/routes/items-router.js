// Obiectele scoase la licitație: oricine este autentificat le vede, doar organizatorul le administrează.
//   GET /api/items, GET /api/items/:id, POST /api/items, PATCH /api/items/:id, DELETE /api/items/:id

import { Router } from "express";
import { ForeignKeyConstraintError, Op } from "sequelize";
import { AUCTION_INCLUDE, auctionView } from "../auction-view.js";
import { badRequest, conflict, notFound } from "../errors.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { CATEGORIES } from "../models/index.js";
import { titleContains } from "../text-search.js";
import {
  checkBody,
  checkQuery,
  pageMeta,
  readId,
  readPagination,
  readQueryChoice,
  readString,
} from "../validation.js";

const ITEM_FIELDS = ["title", "description", "category", "imageUrl"];

const ITEM_SORTS = {
  title: ["title", "ASC"],
  "-title": ["title", "DESC"],
  createdAt: ["createdAt", "ASC"],
  "-createdAt": ["createdAt", "DESC"],
};

export const itemView = (item) => ({
  id: item.id,
  title: item.title,
  description: item.description,
  category: item.category,
  imageUrl: item.imageUrl,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
});

// La creare titlul este obligatoriu; la PATCH se validează doar câmpurile trimise.
function readItemValues(body, { partial }) {
  const values = {};
  if (!partial || body.title !== undefined) {
    values.title = readString(body.title, "title", { min: 3, max: 120 });
  }
  if (body.description !== undefined) {
    values.description = readString(body.description, "description", { min: 0, max: 2000, required: false });
  }
  if (body.category !== undefined) {
    values.category = readString(body.category, "category", { max: 20 });
    if (!CATEGORIES.includes(values.category)) {
      throw badRequest(`Categoria trebuie să fie una dintre: ${CATEGORIES.join(", ")}.`, { field: "category" });
    }
  }
  if (body.imageUrl !== undefined) {
    values.imageUrl = readString(body.imageUrl, "imageUrl", { max: 500, required: false });
    if (values.imageUrl !== null && !/^https?:\/\//i.test(values.imageUrl)) {
      throw badRequest("Adresa imaginii trebuie să înceapă cu http:// sau https://.", { field: "imageUrl" });
    }
  }
  return values;
}

export function createItemsRouter({ db, jwtSecret }) {
  const router = Router();
  const onlyAdmin = requireRole("admin");

  router.use(requireAuth({ db, jwtSecret }));

  router.get("/", async (req, res) => {
    const query = checkQuery(req.query, ["q", "category", "sort", "page", "limit"]);
    const pagination = readPagination(query);
    const category = readQueryChoice(query, "category", CATEGORIES);
    const sort = readQueryChoice(query, "sort", Object.keys(ITEM_SORTS)) ?? "-createdAt";

    const filters = [];
    if (category) filters.push({ category });
    if (query.q !== undefined) {
      const text = readString(query.q, "q", { max: 100 });
      filters.push(titleContains("title", text));
    }

    const { rows, count } = await db.models.Item.findAndCountAll({
      where: { [Op.and]: filters },
      order: [ITEM_SORTS[sort], ["id", "ASC"]], // id = cheie secundară → ordine stabilă între pagini
      limit: pagination.limit,
      offset: pagination.offset,
    });
    res.json({ data: rows.map(itemView), meta: pageMeta(pagination, count) });
  });

  router.get("/:id", async (req, res) => {
    const item = await db.models.Item.findByPk(readId(req.params.id));
    if (!item) throw notFound("Obiectul nu există.");
    // Licitația curentă a obiectului (cel mult una nefinalizată, I7); licitatorii nu văd DRAFT.
    const statuses = req.user.role === "admin" ? ["DRAFT", "SCHEDULED", "ACTIVE"] : ["SCHEDULED", "ACTIVE"];
    const current = await db.models.Auction.findOne({ where: { itemId: item.id, status: statuses }, include: AUCTION_INCLUDE });
    res.json({ data: { item: itemView(item), currentAuction: current ? auctionView(current) : null } });
  });

  router.post("/", onlyAdmin, async (req, res) => {
    const body = checkBody(req.body, ITEM_FIELDS);
    const values = readItemValues(body, { partial: false });
    const item = await db.models.Item.create({ ...values, createdById: req.user.id });
    res.status(201).location(`/api/items/${item.id}`).json({ data: { item: itemView(item) } });
  });

  router.patch("/:id", onlyAdmin, async (req, res) => {
    const id = readId(req.params.id);
    const body = checkBody(req.body, ITEM_FIELDS);
    const values = readItemValues(body, { partial: true });
    const item = await db.models.Item.findByPk(id);
    if (!item) throw notFound("Obiectul nu există.");
    await item.update(values);
    res.json({ data: { item: itemView(item) } });
  });

  router.delete("/:id", onlyAdmin, async (req, res) => {
    const id = readId(req.params.id);
    const item = await db.models.Item.findByPk(id);
    if (!item) throw notFound("Obiectul nu există.");
    // Un obiect cu licitații (chiar și încheiate) rămâne în istoric; cheia externă RESTRICT o garantează și în DB.
    const auctions = await db.models.Auction.count({ where: { itemId: id } });
    if (auctions > 0) throw conflict("ITEM_IN_USE", "Obiectul are licitații și nu poate fi șters.");
    try {
      await item.destroy();
    } catch (error) {
      if (error instanceof ForeignKeyConstraintError) {
        throw conflict("ITEM_IN_USE", "Obiectul are licitații și nu poate fi șters.");
      }
      throw error;
    }
    res.status(204).end();
  });

  return router;
}
