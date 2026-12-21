// câștigă oferta acceptată cu suma cea mai mare; fără oferte rezultatul e UNSOLD
export function decideOutcome(acceptedBids) {
  let best = null;
  for (const bid of acceptedBids) {
    if (best === null || bid.amount > best.amount) best = bid;
  }
  if (best === null) return { outcome: "UNSOLD", winnerId: null, finalPrice: null };
  return { outcome: "SOLD", winnerId: best.bidderId, finalPrice: best.amount };
}
