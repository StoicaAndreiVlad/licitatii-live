// Transformă query string-ul de la GET /api/auctions în opțiuni Sequelize (filtrare, ordonare, paginare),
// după modelul buildNoteQuery din seminarul 6. Orice parametru invalid → 400 VALIDATION_ERROR.

import { Op, Sequelize } from "sequelize";
import { AUCTION_INCLUDE } from "./auction-view.js";
import { badRequest } from "./errors.js";
import { AUCTION_STATUSES, CATEGORIES, MAX_AMOUNT } from "./models/index.js";
import { titleContains } from "./text-search.js";
import { checkQuery, readPagination, readQueryChoice, readQueryInteger, readString } from "./validation.js";

// Prețul afișat: prețul curent sau, dacă nu există oferte, prețul de pornire.
const PRICE = Sequelize.fn("COALESCE", Sequelize.col("Auction.currentPrice"), Sequelize.col("Auction.startPrice"));

const AUCTION_SORTS = {
  endsAt: ["endsAt", "ASC"],
  "-endsAt": ["endsAt", "DESC"],
  currentPrice: [PRICE, "ASC"],
  "-currentPrice": [PRICE, "DESC"],
  createdAt: ["createdAt", "ASC"],
  "-createdAt": ["createdAt", "DESC"],
};

export function buildAuctionQuery(query, user) {
  checkQuery(query, ["status", "category", "q", "minPrice", "maxPrice", "sort", "page", "limit"]);
  const pagination = readPagination(query);
  const status = readQueryChoice(query, "status", AUCTION_STATUSES);
  const category = readQueryChoice(query, "category", CATEGORIES);
  const sort = readQueryChoice(query, "sort", Object.keys(AUCTION_SORTS)) ?? "-createdAt";
  const minPrice = readQueryInteger(query, "minPrice", { min: 0, max: MAX_AMOUNT, defaultValue: undefined });
  const maxPrice = readQueryInteger(query, "maxPrice", { min: 0, max: MAX_AMOUNT, defaultValue: undefined });
  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
    throw badRequest("minPrice nu poate fi mai mare decât maxPrice.", { param: "minPrice" });
  }

  const filters = [];
  // Licitatorii nu văd niciodată licitații DRAFT, nici dacă le cer explicit cu ?status=DRAFT (AC5.4).
  if (user.role !== "admin") filters.push({ status: { [Op.ne]: "DRAFT" } });
  if (status) filters.push({ status });
  if (minPrice !== undefined) filters.push(Sequelize.where(PRICE, { [Op.gte]: minPrice }));
  if (maxPrice !== undefined) filters.push(Sequelize.where(PRICE, { [Op.lte]: maxPrice }));

  // Filtrele pe obiect (categorie, titlu) se aplică pe tabela Items, prin asocierea „item”.
  const itemFilters = [];
  if (category) itemFilters.push({ category });
  if (query.q !== undefined) itemFilters.push(titleContains("item.title", readString(query.q, "q", { max: 100 })));

  const [itemInclude, leaderInclude] = AUCTION_INCLUDE;
  const options = {
    where: { [Op.and]: filters },
    include: [
      itemFilters.length > 0 ? { ...itemInclude, where: { [Op.and]: itemFilters } } : itemInclude,
      leaderInclude,
    ],
    order: [AUCTION_SORTS[sort], ["id", "ASC"]], // id = cheie secundară → paginile nu se suprapun
    limit: pagination.limit,
    offset: pagination.offset,
  };
  return { options, pagination };
}
