// CONTRAEXEMPLU — folosit DOAR în testul CON-5, ca unsafe-book-seats.js din seminarul 7.
// „Citește → verifică → scrie” fără tranzacție: cererile simultane citesc același preț, toate trec de
// verificare și își scriu rezultatul una peste alta. Nu este montat în nicio rută.

import { evaluateBid } from "./domain/bid-rules.js";

export async function unsafePlaceBid(db, { auctionId, bidder, amount, now }) {
  const { Auction, Bid } = db.models;
  const auction = await Auction.findByPk(auctionId);
  const decision = evaluateBid(auction, { bidderId: bidder.id, amount, role: bidder.role }, now);
  if (!decision.ok) return { accepted: false, decision };

  // Fereastra dintre citire și scriere: aici ajung și celelalte cereri, cu aceeași stare citită.
  await new Promise((resolve) => setTimeout(resolve, 5));

  const seq = auction.version + 1;
  await Auction.update({ currentPrice: amount, leaderId: bidder.id, version: seq }, { where: { id: auctionId } });
  const bid = await Bid.create({ auctionId, bidderId: bidder.id, amount, status: "ACCEPTED", seq, createdAt: now });
  return { accepted: true, bid };
}
