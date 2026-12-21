import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decideOutcome } from "../../src/domain/winner.js";

describe("decideOutcome — desemnarea câștigătorului (R10, I6)", () => {
  it("U-WIN-1: fără oferte acceptate → UNSOLD, fără câștigător", () => {
    assert.deepEqual(decideOutcome([]), { outcome: "UNSOLD", winnerId: null, finalPrice: null });
  });

  it("U-WIN-2: câștigă autorul ofertei cu suma maximă", () => {
    const bids = [
      { bidderId: 1, amount: 100 },
      { bidderId: 2, amount: 150 },
      { bidderId: 3, amount: 120 },
    ];
    assert.deepEqual(decideOutcome(bids), { outcome: "SOLD", winnerId: 2, finalPrice: 150 });
  });

  it("AC3.2: rezultatul nu depinde de ordinea ofertelor", () => {
    const bids = [
      { bidderId: 4, amount: 300 },
      { bidderId: 5, amount: 350 },
      { bidderId: 6, amount: 400 },
      { bidderId: 4, amount: 450 },
    ];
    const expected = { outcome: "SOLD", winnerId: 4, finalPrice: 450 };
    assert.deepEqual(decideOutcome(bids), expected);
    assert.deepEqual(decideOutcome([...bids].reverse()), expected);
    assert.deepEqual(decideOutcome([bids[2], bids[0], bids[3], bids[1]]), expected);
  });
});
