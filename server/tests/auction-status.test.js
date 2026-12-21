import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createTestApp, createUser, loginAs } from "./helpers.js";

// Tranzițiile licitației prin API: AC1.4–AC1.6, AC3.3, R9, I-AUC-2 (docs/requirements.md §4 și §7).
describe("licitații — tranziții de stare", () => {
  let db;
  let app;
  let events;
  let admin;
  let ana;
  let organizer;
  let bidder;
  const emitted = [];

  async function makeAuction(values = {}) {
    const item = await db.models.Item.create({ title: `Obiect ${Math.random()}`, category: "arta", createdById: admin.id });
    return db.models.Auction.create({ itemId: item.id, createdById: admin.id, startPrice: 100, minIncrement: 10, durationSec: 300, ...values });
  }

  const putStatus = (agent, auction, body) => agent.put(`/api/auctions/${auction.id}/status`).send(body);

  before(async () => {
    ({ db, app, events } = await createTestApp());
    events.on("auction:status", (event) => emitted.push(event));
    admin = await createUser(db, { email: "organizator@test.ro", role: "admin", displayName: "Organizator" });
    ana = await createUser(db, { email: "ana@test.ro", displayName: "Ana" });
    organizer = await loginAs(app, "organizator@test.ro");
    bidder = await loginAs(app, "ana@test.ro");
  });

  after(() => db.cleanup());

  it("AC1.4: pornirea imediată fixează startsAt și endsAt după ceasul serverului și emite evenimentul", async () => {
    const auction = await makeAuction();
    emitted.length = 0;
    const res = await putStatus(organizer, auction, { status: "ACTIVE" }).expect(200);
    const view = res.body.data.auction;
    assert.equal(view.status, "ACTIVE");
    assert.equal(view.startsAt, "2026-12-01T18:00:00.000Z");
    assert.equal(view.endsAt, "2026-12-01T18:05:00.000Z");
    assert.equal(view.version, 1);
    assert.equal(emitted.length, 1);
    assert.deepEqual(
      { auctionId: emitted[0].auctionId, seq: emitted[0].seq, status: emitted[0].status },
      { auctionId: auction.id, seq: 1, status: "ACTIVE" },
    );
  });

  it("AC1.6 / I-AUC-2: aceeași tranziție repetată → 200, fără efect și fără eveniment", async () => {
    const auction = await makeAuction();
    await putStatus(organizer, auction, { status: "ACTIVE" }).expect(200);
    emitted.length = 0;
    const again = await putStatus(organizer, auction, { status: "ACTIVE" }).expect(200);
    assert.equal(again.body.data.auction.version, 1);
    assert.equal(again.body.data.auction.endsAt, "2026-12-01T18:05:00.000Z");
    assert.equal(emitted.length, 0);
  });

  it("programare: startsAt cu cel puțin 30 s în viitor; retragerea programării șterge termenele", async () => {
    const auction = await makeAuction();
    for (const startsAt of ["2026-12-01T18:00:10.000Z", "2026-11-30T10:00:00.000Z", "mâine", 12345]) {
      const res = await putStatus(organizer, auction, { status: "SCHEDULED", startsAt }).expect(400);
      assert.equal(res.body.error.details.field, "startsAt");
    }
    await putStatus(organizer, auction, { status: "SCHEDULED" }).expect(400);

    const scheduled = await putStatus(organizer, auction, { status: "SCHEDULED", startsAt: "2026-12-01T19:00:00.000Z" }).expect(200);
    assert.equal(scheduled.body.data.auction.startsAt, "2026-12-01T19:00:00.000Z");
    assert.equal(scheduled.body.data.auction.endsAt, "2026-12-01T19:05:00.000Z");

    const back = await putStatus(organizer, auction, { status: "DRAFT" }).expect(200);
    assert.equal(back.body.data.auction.startsAt, null);
    assert.equal(back.body.data.auction.version, 2);
  });

  it("R9: o licitație ACTIVE cu oferte acceptate nu poate fi anulată; fără oferte, da", async () => {
    const withBids = await makeAuction({
      status: "ACTIVE", version: 2, startsAt: new Date("2026-12-01T17:59:00Z"), endsAt: new Date("2026-12-01T18:04:00Z"),
      currentPrice: 100, leaderId: ana.id,
    });
    await db.models.Bid.create({ auctionId: withBids.id, bidderId: ana.id, amount: 100, status: "ACCEPTED", seq: 2 });
    const res = await putStatus(organizer, withBids, { status: "CANCELLED" }).expect(409);
    assert.equal(res.body.error.code, "AUCTION_HAS_BIDS");
    assert.equal((await db.models.Auction.findByPk(withBids.id)).status, "ACTIVE");

    const empty = await makeAuction({ status: "ACTIVE", version: 1, startsAt: new Date("2026-12-01T17:59:00Z"), endsAt: new Date("2026-12-01T18:04:00Z") });
    const cancelled = await putStatus(organizer, empty, { status: "CANCELLED" }).expect(200);
    assert.equal(cancelled.body.data.auction.status, "CANCELLED");
  });

  it("AC3.3: ENDED nu se poate cere prin API, iar stările finale nu se mai schimbă", async () => {
    const active = await makeAuction({ status: "ACTIVE", version: 1, startsAt: new Date("2026-12-01T17:59:00Z"), endsAt: new Date("2026-12-01T18:04:00Z") });
    const forbidden = await putStatus(organizer, active, { status: "ENDED" }).expect(403);
    assert.equal(forbidden.body.error.code, "FORBIDDEN");

    const ended = await makeAuction({
      status: "ENDED", outcome: "UNSOLD", version: 2,
      startsAt: new Date("2026-11-01T10:00:00Z"), endsAt: new Date("2026-11-01T10:05:00Z"), endedAt: new Date("2026-11-01T10:05:00Z"),
    });
    const invalid = await putStatus(organizer, ended, { status: "ACTIVE" }).expect(409);
    assert.equal(invalid.body.error.code, "INVALID_TRANSITION");

    const cancelled = await makeAuction({ status: "CANCELLED", version: 1 });
    await putStatus(organizer, cancelled, { status: "DRAFT" }).expect(409);
  });

  it("AC1.5: un licitator nu poate schimba starea (403), iar starea rămâne aceeași", async () => {
    const auction = await makeAuction();
    const res = await putStatus(bidder, auction, { status: "ACTIVE" }).expect(403);
    assert.equal(res.body.error.code, "FORBIDDEN");
    assert.equal((await db.models.Auction.findByPk(auction.id)).status, "DRAFT");
  });

  it("validează cererea de tranziție", async () => {
    const auction = await makeAuction();
    await putStatus(organizer, auction, { status: "FOO" }).expect(400);
    await putStatus(organizer, auction, {}).expect(400);
    await putStatus(organizer, auction, { status: "ACTIVE", startsAt: "2026-12-01T19:00:00.000Z" }).expect(400);
    await putStatus(organizer, auction, { status: "ACTIVE", force: true }).expect(400);
    await organizer.put("/api/auctions/999999/status").send({ status: "ACTIVE" }).expect(404);
  });

  it("compare-and-set: dacă licitația se schimbă între citire și scriere → 409 CONCURRENT_UPDATE", async () => {
    const auction = await makeAuction({ status: "ACTIVE", version: 1, startsAt: new Date("2026-12-01T17:59:00Z"), endsAt: new Date("2026-12-01T18:04:00Z") });
    // Simulăm o ofertă acceptată exact între verificarea ofertelor și UPDATE (version crește).
    const originalCount = db.models.Bid.count;
    db.models.Bid.count = async function countThenInterfere(...args) {
      const result = await originalCount.apply(this, args);
      await db.models.Auction.update({ version: 2 }, { where: { id: auction.id } });
      return result;
    };
    try {
      const res = await putStatus(organizer, auction, { status: "CANCELLED" }).expect(409);
      assert.equal(res.body.error.code, "CONCURRENT_UPDATE");
    } finally {
      db.models.Bid.count = originalCount;
    }
    assert.equal((await db.models.Auction.findByPk(auction.id)).status, "ACTIVE");
  });
});
