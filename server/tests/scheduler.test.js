import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { after, before, beforeEach, describe, it } from "node:test";
import { checkInvariants } from "../src/invariants.js";
import { createScheduler } from "../src/scheduler.js";
import { createTestApp, createUser, loginAs, silentLogger } from "./helpers.js";

describe("planificatorul", () => {
  let ctx;
  let scheduler;
  let admin;
  let ana;
  let bogdan;
  let anaAgent;
  let bogdanAgent;
  const statusEvents = [];

  async function makeAuction(values) {
    const item = await ctx.db.models.Item.create({ title: `Obiect ${Math.random()}`, category: "arta", createdById: admin.id });
    return ctx.db.models.Auction.create({
      itemId: item.id, createdById: admin.id, startPrice: 100, minIncrement: 10, durationSec: 300, ...values,
    });
  }

  // licitație activă care se termină la ora dată
  const activeUntil = (endsAt) => ({
    status: "ACTIVE", version: 1, startsAt: new Date(new Date(endsAt).getTime() - 300_000), endsAt: new Date(endsAt),
  });

  before(async () => {
    ctx = await createTestApp();
    ctx.events.on("auction:status", (event) => statusEvents.push(event));
    scheduler = createScheduler({ db: ctx.db, clock: ctx.clock, events: ctx.events, logger: silentLogger });
    admin = await createUser(ctx.db, { email: "organizator@test.ro", role: "admin" });
    ana = await createUser(ctx.db, { email: "ana@test.ro", displayName: "Ana" });
    bogdan = await createUser(ctx.db, { email: "bogdan@test.ro", displayName: "Bogdan" });
    anaAgent = await loginAs(ctx.app, "ana@test.ro");
    bogdanAgent = await loginAs(ctx.app, "bogdan@test.ro");
  });

  beforeEach(async () => {
    ctx.clock.set("2026-12-01T18:00:00.000Z");
    await scheduler.tick();
    ctx.clock.set("2026-12-01T18:00:00.000Z");
    statusEvents.length = 0;
  });

  after(() => ctx.db.cleanup());

  it("I-END-1 / AC3.1: la endsAt licitația devine ENDED, câștigă oferta maximă, se emite evenimentul", async () => {
    const auction = await makeAuction(activeUntil("2026-12-01T18:05:00.000Z"));
    await anaAgent.post(`/api/auctions/${auction.id}/bids`).send({ amount: 100 }).expect(201);
    await bogdanAgent.post(`/api/auctions/${auction.id}/bids`).send({ amount: 130 }).expect(201);

    // cu 1 ms înainte de termen licitația e încă activă
    ctx.clock.set("2026-12-01T18:04:59.999Z");
    await scheduler.tick();
    assert.equal((await ctx.db.models.Auction.findByPk(auction.id)).status, "ACTIVE");

    // la termen se închide și câștigă oferta mai mare
    ctx.clock.set("2026-12-01T18:05:00.000Z");
    await scheduler.tick();
    const ended = await ctx.db.models.Auction.findByPk(auction.id);
    assert.deepEqual(
      [ended.status, ended.outcome, ended.leaderId, ended.currentPrice, ended.version, ended.endedAt.toISOString()],
      ["ENDED", "SOLD", bogdan.id, 130, 4, "2026-12-01T18:05:00.000Z"],
    );
    assert.equal(statusEvents.length, 1);
    assert.deepEqual(
      { seq: statusEvents[0].seq, status: statusEvents[0].status, outcome: statusEvents[0].outcome, winner: statusEvents[0].winner },
      { seq: 4, status: "ENDED", outcome: "SOLD", winner: { id: bogdan.id, displayName: "Bogdan" } },
    );

    const late = await anaAgent.post(`/api/auctions/${auction.id}/bids`).send({ amount: 500 }).expect(409);
    assert.equal(late.body.error.code, "AUCTION_CLOSED");
    const wins = await bogdanAgent.get("/api/me/wins").expect(200);
    assert.ok(wins.body.data.some((a) => a.id === auction.id));
    const view = await anaAgent.get(`/api/auctions/${auction.id}`).expect(200);
    assert.deepEqual(view.body.data.auction.winner, { id: bogdan.id, displayName: "Bogdan" });
  });

  it("AC3.4: o licitație fără oferte se închide UNSOLD, fără câștigător", async () => {
    const auction = await makeAuction(activeUntil("2026-12-01T18:01:00.000Z"));
    ctx.clock.set("2026-12-01T18:01:00.000Z");
    await scheduler.tick();
    const ended = await ctx.db.models.Auction.findByPk(auction.id);
    assert.deepEqual([ended.status, ended.outcome, ended.leaderId], ["ENDED", "UNSOLD", null]);
    assert.equal(statusEvents.at(-1).winner, null);
  });

  it("pornește licitațiile programate la startsAt, cu termenul calculat de server", async () => {
    const auction = await makeAuction({
      status: "SCHEDULED", version: 1,
      startsAt: new Date("2026-12-01T18:10:00.000Z"), endsAt: new Date("2026-12-01T18:15:00.000Z"),
    });
    ctx.clock.set("2026-12-01T18:09:59.000Z");
    await scheduler.tick();
    assert.equal((await ctx.db.models.Auction.findByPk(auction.id)).status, "SCHEDULED");

    ctx.clock.set("2026-12-01T18:10:00.250Z");
    await scheduler.tick();
    const started = await ctx.db.models.Auction.findByPk(auction.id);
    assert.equal(started.status, "ACTIVE");
    assert.equal(started.version, 2);
    assert.equal(started.endsAt.toISOString(), "2026-12-01T18:15:00.250Z");
    assert.deepEqual(statusEvents.map((e) => [e.auctionId, e.status, e.seq]), [[auction.id, "ACTIVE", 2]]);
  });

  it("închide la primul tick licitațiile expirate cât timp serverul a fost oprit", async () => {
    const auction = await makeAuction(activeUntil("2026-11-30T10:00:00.000Z"));
    await scheduler.tick();
    assert.equal((await ctx.db.models.Auction.findByPk(auction.id)).status, "ENDED");
  });

  it("două tick-uri simultane nu închid aceeași licitație de două ori", async () => {
    const auction = await makeAuction(activeUntil("2026-12-01T18:00:00.000Z"));
    // trei tick-uri deodată: licitația trebuie închisă o singură dată
    await Promise.all([scheduler.tick(), scheduler.tick(), scheduler.tick()]);
    assert.equal(statusEvents.filter((e) => e.auctionId === auction.id).length, 1);
    assert.equal((await ctx.db.models.Auction.findByPk(auction.id)).version, 2);
  });

  it("CON-4: oferte concurente chiar la termen, cu planificatorul rulând în paralel", async () => {
    const endsAt = new Date("2026-12-01T18:20:00.000Z");
    const auction = await makeAuction(activeUntil(endsAt));
    const agents = [anaAgent, bogdanAgent];
    let time = endsAt.getTime() - 40;
    // ceasul avansează cu 5 ms la fiecare citire, ca ofertele să cadă chiar în ultimele milisecunde
    const original = ctx.clock.now;
    ctx.clock.now = () => {
      const value = new Date(time);
      time += 5;
      return value;
    };
    try {
      const requests = Array.from({ length: 20 }, (_, i) => agents[i % 2]
        .post(`/api/auctions/${auction.id}/bids`)
        .send({ amount: 100 + 10 * i }));
      await Promise.all([...requests, scheduler.tick(), scheduler.tick()]);
      await scheduler.tick();
    } finally {
      ctx.clock.now = original;
    }

    const final = await ctx.db.models.Auction.findByPk(auction.id);
    assert.equal(final.status, "ENDED");
    const accepted = await ctx.db.models.Bid.findAll({ where: { auctionId: auction.id, status: "ACCEPTED" } });
    assert.ok(accepted.every((bid) => bid.createdAt < endsAt), "nicio ofertă acceptată după termen (I2)");
    const best = accepted.reduce((a, b) => (b.amount > a.amount ? b : a), accepted[0]);
    if (best) {
      assert.deepEqual([final.outcome, final.leaderId, final.currentPrice], ["SOLD", best.bidderId, best.amount]);
    } else {
      assert.equal(final.outcome, "UNSOLD");
    }
    assert.deepEqual(await checkInvariants(ctx.db.models), []);
  });

  it("start() rulează tick-uri periodic, iar stop() le oprește", async () => {
    const timed = createScheduler({ db: ctx.db, clock: ctx.clock, events: ctx.events, intervalMs: 10, logger: silentLogger });
    const auction = await makeAuction(activeUntil("2026-12-01T18:00:00.000Z"));
    timed.start();
    try {
      for (let i = 0; i < 50 && (await ctx.db.models.Auction.findByPk(auction.id)).status !== "ENDED"; i += 1) {
        await sleep(10);
      }
    } finally {
      timed.stop();
    }
    assert.equal((await ctx.db.models.Auction.findByPk(auction.id)).status, "ENDED");
  });
});
