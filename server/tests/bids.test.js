import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import { createTestApp, createUser, loginAs } from "./helpers.js";

// Plasarea ofertelor și istoricul: AC2.1–AC2.5, I-BID-1..4, I-PERM-2, U-VAL-1 prin API.
describe("oferte", () => {
  let db;
  let app;
  let clock;
  let events;
  let admin;
  let ana;
  let bogdan;
  let organizer;
  let anaAgent;
  let bogdanAgent;
  let auction;
  const accepted = [];

  async function makeAuction(values = {}) {
    const item = await db.models.Item.create({ title: `Obiect ${Math.random()}`, category: "arta", createdById: admin.id });
    return db.models.Auction.create({
      itemId: item.id,
      createdById: admin.id,
      startPrice: 100,
      minIncrement: 10,
      durationSec: 300,
      status: "ACTIVE",
      version: 1,
      startsAt: new Date("2026-12-01T18:00:00.000Z"),
      endsAt: new Date("2026-12-01T18:05:00.000Z"),
      ...values,
    });
  }

  const bid = (agent, amount, target = auction) => agent.post(`/api/auctions/${target.id}/bids`).send({ amount });

  before(async () => {
    ({ db, app, clock, events } = await createTestApp());
    events.on("bid:accepted", (event) => accepted.push(event));
    admin = await createUser(db, { email: "organizator@test.ro", role: "admin", displayName: "Organizator" });
    ana = await createUser(db, { email: "ana@test.ro", displayName: "Ana" });
    bogdan = await createUser(db, { email: "bogdan@test.ro", displayName: "Bogdan" });
    organizer = await loginAs(app, "organizator@test.ro");
    anaAgent = await loginAs(app, "ana@test.ro");
    bogdanAgent = await loginAs(app, "bogdan@test.ro");
  });

  beforeEach(async () => {
    clock.set("2026-12-01T18:01:00.000Z");
    accepted.length = 0;
    auction = await makeAuction();
  });

  after(() => db.cleanup());

  it("I-BID-1 / AC2.1: o ofertă validă devine lider; DB și evenimentul live sunt coerente", async () => {
    const res = await bid(anaAgent, 100).expect(201);
    const { data } = res.body;
    assert.deepEqual(data.bid, { id: data.bid.id, amount: 100, seq: 2, createdAt: "2026-12-01T18:01:00.000Z" });
    assert.deepEqual(data.auction.leader, { id: ana.id, displayName: "Ana" });
    assert.equal(data.auction.minNextBid, 110);
    assert.equal(data.auction.version, 2);

    const stored = await db.models.Bid.findByPk(data.bid.id);
    assert.equal(stored.status, "ACCEPTED");
    assert.equal(stored.createdAt.toISOString(), "2026-12-01T18:01:00.000Z"); // ceasul serverului, nu al Sequelize
    const fresh = await db.models.Auction.findByPk(auction.id);
    assert.deepEqual([fresh.currentPrice, fresh.leaderId, fresh.version], [100, ana.id, 2]);

    assert.equal(accepted.length, 1);
    assert.equal(accepted[0].seq, 2);
    assert.equal(accepted[0].bid.bidder.displayName, "Ana");
    assert.equal(JSON.stringify(accepted[0]).includes("ana@test.ro"), false);
  });

  it("I-BID-2 / AC2.2: o ofertă prea mică → 409 cu minimul; se păstrează ca REJECTED, licitația nu se schimbă (I3)", async () => {
    await bid(anaAgent, 100).expect(201);
    accepted.length = 0;
    const res = await bid(bogdanAgent, 105).expect(409);
    assert.equal(res.body.error.code, "BID_TOO_LOW");
    assert.equal(res.body.error.details.minAmount, 110);

    const rejected = await db.models.Bid.findOne({ where: { auctionId: auction.id, bidderId: bogdan.id } });
    assert.deepEqual([rejected.status, rejected.rejectReason, rejected.seq], ["REJECTED", "BID_TOO_LOW", null]);
    const fresh = await db.models.Auction.findByPk(auction.id);
    assert.deepEqual([fresh.currentPrice, fresh.leaderId, fresh.version], [100, ana.id, 2]);
    assert.equal(accepted.length, 0); // RTM-7: nicio notificare pentru o ofertă respinsă
  });

  it("AC2.4: liderul nu se poate supralicita singur (409 ALREADY_LEADING)", async () => {
    await bid(anaAgent, 100).expect(201);
    const res = await bid(anaAgent, 200).expect(409);
    assert.equal(res.body.error.code, "ALREADY_LEADING");
  });

  it("I-BID-3 / AC2.3: termenul este decis de ceasul serverului", async () => {
    clock.set("2026-12-01T18:04:59.999Z");
    await bid(anaAgent, 100).expect(201);
    clock.set("2026-12-01T18:05:00.000Z"); // exact la endsAt licitația este închisă
    const res = await bid(bogdanAgent, 200).expect(409);
    assert.equal(res.body.error.code, "AUCTION_CLOSED");
    const late = await db.models.Bid.findOne({ where: { auctionId: auction.id, bidderId: bogdan.id } });
    assert.equal(late.status, "REJECTED");
    assert.equal(late.rejectReason, "AUCTION_CLOSED");
  });

  it("o licitație programată sau încheiată nu primește oferte; DRAFT și inexistentă → 404", async () => {
    const scheduled = await makeAuction({ status: "SCHEDULED", version: 1, startsAt: new Date("2026-12-01T19:00:00Z"), endsAt: new Date("2026-12-01T19:05:00Z") });
    const notActive = await bid(anaAgent, 100, scheduled).expect(409);
    assert.equal(notActive.body.error.code, "AUCTION_NOT_ACTIVE");

    const draft = await makeAuction({ status: "DRAFT", version: 0, startsAt: null, endsAt: null });
    await bid(anaAgent, 100, draft).expect(404);
    assert.equal(await db.models.Bid.count({ where: { auctionId: draft.id } }), 0);
    await anaAgent.post("/api/auctions/999999/bids").send({ amount: 100 }).expect(404);
  });

  it("I-PERM-2 / R5: organizatorul nu poate licita (403), iar cererea nu intră în istoric", async () => {
    const res = await bid(organizer, 100).expect(403);
    assert.equal(res.body.error.code, "FORBIDDEN");
    assert.equal(await db.models.Bid.count({ where: { auctionId: auction.id } }), 0);
    await request(app).post(`/api/auctions/${auction.id}/bids`).send({ amount: 100 }).expect(401);
  });

  it("U-VAL-1 / AC2.5: sumele invalide → 400 și nu se scrie nimic", async () => {
    for (const amount of ["100", 10.5, -1, 0, null, 1e12, true]) {
      const res = await bid(anaAgent, amount).expect(400);
      assert.equal(res.body.error.code, "VALIDATION_ERROR", `amount = ${JSON.stringify(amount)}`);
    }
    await anaAgent.post(`/api/auctions/${auction.id}/bids`).send({}).expect(400);
    await anaAgent.post(`/api/auctions/${auction.id}/bids`).send({ amount: 100, bidderId: bogdan.id }).expect(400);
    assert.equal(await db.models.Bid.count({ where: { auctionId: auction.id } }), 0);
  });

  it("I-BID-4: o eroare în mijlocul tranzacției → 500 și rollback complet", async () => {
    const originalCreate = db.models.Bid.create;
    db.models.Bid.create = async () => {
      throw new Error("disc plin (simulat)");
    };
    try {
      const res = await bid(anaAgent, 100).expect(500);
      assert.equal(res.body.error.code, "INTERNAL_ERROR");
    } finally {
      db.models.Bid.create = originalCreate;
    }
    const fresh = await db.models.Auction.findByPk(auction.id);
    assert.deepEqual([fresh.currentPrice, fresh.leaderId, fresh.version], [null, null, 1]);
    assert.equal(accepted.length, 0);
  });

  it("istoricul ofertelor: ordonare, filtre, afterSeq, fără date sensibile", async () => {
    await bid(anaAgent, 100).expect(201);
    clock.set("2026-12-01T18:01:01.000Z");
    await bid(bogdanAgent, 105).expect(409);
    clock.set("2026-12-01T18:01:02.000Z");
    await bid(bogdanAgent, 120).expect(201);
    clock.set("2026-12-01T18:01:03.000Z");
    await bid(anaAgent, 150).expect(201);

    const all = await bogdanAgent.get(`/api/auctions/${auction.id}/bids`).expect(200);
    assert.deepEqual(all.body.data.map((b) => b.amount), [150, 120, 105, 100]);
    assert.equal(all.body.meta.total, 4);
    assert.equal(JSON.stringify(all.body).includes("@test.ro"), false);

    const oldestFirst = await anaAgent.get(`/api/auctions/${auction.id}/bids`).query({ sort: "createdAt", status: "ACCEPTED" }).expect(200);
    assert.deepEqual(oldestFirst.body.data.map((b) => b.seq), [2, 3, 4]);

    const afterSeq = await anaAgent.get(`/api/auctions/${auction.id}/bids`).query({ afterSeq: 2, sort: "createdAt" }).expect(200);
    assert.deepEqual(afterSeq.body.data.map((b) => b.seq), [3, 4]);

    const rejected = await organizer.get(`/api/auctions/${auction.id}/bids`).query({ status: "REJECTED" }).expect(200);
    assert.deepEqual(rejected.body.data.map((b) => b.rejectReason), ["BID_TOO_LOW"]);

    for (const query of [{ afterSeq: -1 }, { status: "PENDING" }, { sort: "amount" }, { status: "REJECTED", afterSeq: 1 }, { limit: 100 }]) {
      await anaAgent.get(`/api/auctions/${auction.id}/bids`).query(query).expect(400);
    }

    const draft = await makeAuction({ status: "DRAFT", version: 0, startsAt: null, endsAt: null });
    await anaAgent.get(`/api/auctions/${draft.id}/bids`).expect(404);
    await organizer.get(`/api/auctions/${draft.id}/bids`).expect(200);
  });
});
