// Forma publică a unei licitații, folosită de rutele REST și (din M2) de evenimentele live.
// Despre utilizatori trimitem doar id-ul și numele afișat, niciodată e-mailul sau hash-ul parolei.

import { minimumBid } from "./domain/bid-rules.js";

// Asocierile încărcate împreună cu o licitație.
export const AUCTION_INCLUDE = [
  { association: "item", attributes: ["id", "title", "category", "imageUrl"] },
  { association: "leader", attributes: ["id", "displayName"] },
];

const personView = (user) => (user ? { id: user.id, displayName: user.displayName } : null);

export function auctionView(auction) {
  const leader = personView(auction.leader);
  return {
    id: auction.id,
    itemId: auction.itemId,
    item: auction.item
      ? { id: auction.item.id, title: auction.item.title, category: auction.item.category, imageUrl: auction.item.imageUrl }
      : null,
    status: auction.status,
    startPrice: auction.startPrice,
    minIncrement: auction.minIncrement,
    durationSec: auction.durationSec,
    currentPrice: auction.currentPrice,
    minNextBid: minimumBid(auction),
    leader,
    // Câștigătorul este liderul în momentul închiderii (R10); există doar pentru ENDED cu outcome SOLD.
    winner: auction.status === "ENDED" && auction.outcome === "SOLD" ? leader : null,
    version: auction.version,
    startsAt: auction.startsAt,
    endsAt: auction.endsAt,
    outcome: auction.outcome,
    endedAt: auction.endedAt,
    createdAt: auction.createdAt,
  };
}

// Licitațiile DRAFT sunt vizibile doar organizatorului (docs/requirements.md, matricea de permisiuni).
export const canSeeAuction = (auction, user) => auction.status !== "DRAFT" || user.role === "admin";

export async function findAuction(db, id) {
  return db.models.Auction.findByPk(id, { include: AUCTION_INCLUDE });
}

// Evenimentul live trimis la fiecare schimbare de stare (docs/architecture.md §6, „auction:status”).
// seq = version după schimbare (R11), ca reducerul din client să poată ordona evenimentele.
export function statusEvent(auction, now) {
  const view = auctionView(auction);
  return {
    auctionId: view.id,
    seq: view.version,
    status: view.status,
    outcome: view.outcome,
    winner: view.winner,
    currentPrice: view.currentPrice,
    startsAt: view.startsAt,
    endsAt: view.endsAt,
    serverTime: now.toISOString(),
  };
}
