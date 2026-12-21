import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { placeBid } from "../src/bid-service.js";
import { checkInvariants } from "../src/invariants.js";
import { createRng } from "../src/seed.js";
import { unsafePlaceBid } from "../src/unsafe-place-bid.js";
import { createTestApp, createUser, loginAs } from "./helpers.js";

// Pachetul CON — verificările obligatorii CON-1..CON-6 (docs/packages/con-concurenta.md §5).
// Fișa temei: „oferte simultane la același preț, cu verificarea istoricului DB”; „20 licitatori, 100 oferte”.

const BIDDERS = 20;

describe("pachetul CON — oferte concurente", () => {
  let ctx;
  let admin;
  let veteran; // licitator din afara celor 20, folosit ca lider inițial
  const bidders = [];
  const agents = [];

  // Licitație ACTIVE cu o ofertă acceptată de 1000 (liderul este `veteran`) → minimul următor este 1050.
  async function hotAuction({ endsAt = new Date("2026-12-01T18:05:00.000Z") } = {}) {
    const { Item, Auction, Bid } = ctx.db.models;
    const item = await Item.create({ title: `Licitație fierbinte ${Math.random()}`, category: "arta", createdById: admin.id });
    const auction = await Auction.create({
      itemId: item.id, createdById: admin.id, startPrice: 500, minIncrement: 50, durationSec: 300,
      status: "ACTIVE", startsAt: new Date("2026-12-01T18:00:00.000Z"), endsAt,
      currentPrice: 1000, leaderId: veteran.id, version: 2,
    });
    await Bid.create({ auctionId: auction.id, bidderId: veteran.id, amount: 1000, status: "ACCEPTED", seq: 2, createdAt: new Date("2026-12-01T18:00:30.000Z") });
    return auction;
  }

  // Toți cei 20 de licitatori trimit în același timp câte o ofertă.
  const sendTogether = (auction, amountFor) => Promise.all(
    agents.map((agent, index) => agent.post(`/api/auctions/${auction.id}/bids`).send({ amount: amountFor(index) })),
  );

  const countBy = (list, key) => list.reduce((acc, value) => ({ ...acc, [key(value)]: (acc[key(value)] ?? 0) + 1 }), {});

  before(async () => {
    ctx = await createTestApp();
    ctx.clock.set("2026-12-01T18:01:00.000Z");
    admin = await createUser(ctx.db, { email: "organizator@test.ro", role: "admin" });
    veteran = await createUser(ctx.db, { email: "veteran@test.ro", displayName: "Veteran" });
    for (let i = 1; i <= BIDDERS; i += 1) {
      const email = `licitator${i}@test.ro`;
      bidders.push(await createUser(ctx.db, { email, displayName: `Licitator ${i}` }));
      agents.push(await loginAs(ctx.app, email));
    }
  });

  after(() => ctx.db.cleanup());

  async function assertSamePriceRound(auction) {
    const responses = await sendTogether(auction, () => 1050);
    const statuses = countBy(responses, (r) => r.status);
    assert.deepEqual(statuses, { 201: 1, 409: BIDDERS - 1 }, "exact un 201 și 19 × 409, fără 5xx");
    assert.ok(responses.filter((r) => r.status === 409).every((r) => r.body.error.code === "BID_TOO_LOW"));

    // Istoricul din DB: exact o ofertă acceptată la 1050, celelalte 19 respinse cu motiv.
    const bids = await ctx.db.models.Bid.findAll({ where: { auctionId: auction.id, amount: 1050 } });
    assert.deepEqual(countBy(bids, (b) => b.status), { ACCEPTED: 1, REJECTED: BIDDERS - 1 });
    assert.ok(bids.filter((b) => b.status === "REJECTED").every((b) => b.rejectReason === "BID_TOO_LOW" && b.seq === null));

    const winner = bids.find((b) => b.status === "ACCEPTED");
    const winnerResponse = responses.find((r) => r.status === 201);
    assert.equal(winnerResponse.body.data.bid.id, winner.id);
    const fresh = await ctx.db.models.Auction.findByPk(auction.id);
    assert.deepEqual([fresh.currentPrice, fresh.leaderId, fresh.version], [1050, winner.bidderId, 3]);
    assert.equal(winner.seq, 3);
  }

  it("CON-1: 20 oferte simultane la același preț → exact una acceptată, 19 respinse, DB coerentă", async () => {
    const auction = await hotAuction();
    await assertSamePriceRound(auction);
    assert.deepEqual(await checkInvariants(ctx.db.models), []);
  });

  it("CON-2: scenariul CON-1 repetat de 30 de ori, fără nicio cursă", async () => {
    for (let round = 0; round < 30; round += 1) {
      await assertSamePriceRound(await hotAuction());
    }
    assert.deepEqual(await checkInvariants(ctx.db.models), []);
  });

  it("CON-3: 20 licitatori × 5 oferte crescătoare (seed fix) = 100 oferte concurente", async () => {
    const auction = await hotAuction();
    const rng = createRng(9);
    // Fiecare licitator are 5 sume crescătoare (multipli de 10, peste minim) → 100 de cereri trimise deodată.
    const plan = bidders.map(() => {
      let amount = 1000;
      return Array.from({ length: 5 }, () => {
        amount += 50 + 10 * Math.floor(rng() * 20);
        return amount;
      });
    });
    const requests = [];
    for (let round = 0; round < 5; round += 1) {
      agents.forEach((agent, index) => {
        requests.push(agent.post(`/api/auctions/${auction.id}/bids`).send({ amount: plan[index][round] }));
      });
    }
    const responses = await Promise.all(requests);
    assert.equal(responses.length, 100);
    assert.ok(responses.every((r) => r.status === 201 || r.status === 409), "doar 201 sau 409, niciun 5xx");

    const acceptedInDb = await ctx.db.models.Bid.findAll({
      where: { auctionId: auction.id, status: "ACCEPTED" },
      order: [["seq", "ASC"]],
    });
    const created = responses.filter((r) => r.status === 201).length;
    assert.equal(acceptedInDb.length - 1, created, "numărul de 201 = ofertele acceptate noi din DB");
    for (let i = 1; i < acceptedInDb.length; i += 1) {
      assert.equal(acceptedInDb[i].seq, acceptedInDb[i - 1].seq + 1);
      assert.ok(acceptedInDb[i].amount >= acceptedInDb[i - 1].amount + 50, "sume strict crescătoare, pas ≥ minIncrement");
      assert.notEqual(acceptedInDb[i].bidderId, acceptedInDb[i - 1].bidderId, "liderul nu se supralicitează (R4)");
    }
    const rejectedInDb = await ctx.db.models.Bid.count({ where: { auctionId: auction.id, status: "REJECTED" } });
    assert.equal(created + rejectedInDb, 100, "fiecare cerere apare o singură dată în istoric");

    const fresh = await ctx.db.models.Auction.findByPk(auction.id);
    const last = acceptedInDb.at(-1);
    assert.deepEqual([fresh.currentPrice, fresh.leaderId, fresh.version], [last.amount, last.bidderId, last.seq]);
    assert.deepEqual(await checkInvariants(ctx.db.models), []);
  });

  it("CON-4 (termenul): ofertele concurente din ultimele milisecunde nu trec de endsAt", async () => {
    const endsAt = new Date("2026-12-01T18:10:00.000Z");
    const auction = await hotAuction({ endsAt });
    // Ceas care avansează 10 ms la fiecare citire: ofertele procesate mai târziu „sosesc” după termen.
    let time = endsAt.getTime() - 50;
    const original = ctx.clock.now;
    ctx.clock.now = () => {
      const value = new Date(time);
      time += 10;
      return value;
    };
    let responses;
    try {
      responses = await sendTogether(auction, (index) => 1050 + 50 * index);
    } finally {
      ctx.clock.now = original;
    }
    const codes = countBy(responses.filter((r) => r.status === 409), (r) => r.body.error.code);
    assert.ok(responses.some((r) => r.status === 201), "unele oferte ajung înainte de termen");
    assert.ok(codes.AUCTION_CLOSED >= BIDDERS - 5, "ofertele de după termen sunt 409 AUCTION_CLOSED");

    const bids = await ctx.db.models.Bid.findAll({ where: { auctionId: auction.id } });
    assert.ok(bids.filter((b) => b.status === "ACCEPTED").every((b) => b.createdAt < endsAt), "nicio ofertă acceptată după endsAt (I2)");
    assert.ok(bids.filter((b) => b.rejectReason === "AUCTION_CLOSED").every((b) => b.createdAt >= endsAt));
    const best = bids.filter((b) => b.status === "ACCEPTED").sort((a, b) => b.amount - a.amount)[0];
    const fresh = await ctx.db.models.Auction.findByPk(auction.id);
    assert.equal(fresh.leaderId, best.bidderId, "liderul = autorul ofertei acceptate cu suma maximă");
    assert.deepEqual(await checkInvariants(ctx.db.models), []);
  });

  it("CON-5: varianta nesigură (fără tranzacție) strică datele în același scenariu", async (t) => {
    t.mock.method(console, "warn", () => {});
    const auction = await hotAuction();
    const now = new Date("2026-12-01T18:01:00.000Z");
    const results = await Promise.allSettled(bidders.map((bidder) => unsafePlaceBid(ctx.db, {
      auctionId: auction.id, bidder: { id: bidder.id, role: "bidder" }, amount: 1050, now,
    })));
    // Toate cele 20 au citit prețul 1000 și au trecut de verificare → 20 de „câștigători” pentru un singur loc.
    const passedCheck = results.filter((r) => r.status === "rejected" || r.value.accepted).length;
    assert.equal(passedCheck, BIDDERS);
    // Indexul unic a oprit a doua ofertă acceptată la 1050, dar licitația a fost suprascrisă de toate cererile:
    // liderul din licitație nu mai este autorul ofertei acceptate (I5 încălcată).
    const violations = await checkInvariants(ctx.db.models);
    assert.ok(violations.some((v) => v.startsWith(`I5: licitația ${auction.id}`)), JSON.stringify(violations));

    // Curățăm licitația stricată, ca invariantele să poată fi verificate în testele următoare.
    await ctx.db.models.Bid.destroy({ where: { auctionId: auction.id } });
    await ctx.db.models.Auction.update({ status: "CANCELLED", currentPrice: null, leaderId: null }, { where: { id: auction.id } });
  });

  it("CON-6: o eroare între UPDATE și INSERT anulează tot (rollback)", async () => {
    const auction = await hotAuction();
    const bidder = { id: bidders[0].id, role: "bidder" };
    await assert.rejects(
      placeBid(ctx.db, {
        auctionId: auction.id, bidder, amount: 1050, clock: ctx.clock,
        afterAuctionUpdated: async () => {
          throw new Error("eroare injectată după UPDATE");
        },
      }),
      /eroare injectată/,
    );
    const fresh = await ctx.db.models.Auction.findByPk(auction.id);
    assert.deepEqual([fresh.currentPrice, fresh.leaderId, fresh.version], [1000, veteran.id, 2]);
    assert.equal(await ctx.db.models.Bid.count({ where: { auctionId: auction.id } }), 1);
  });

  it("I4: indexul unic oprește o a doua ofertă acceptată la aceeași sumă → 409, nu 500", async () => {
    const auction = await hotAuction();
    // Stare coruptă intenționat: există deja o ofertă ACCEPTED de 1050, dar licitația „nu știe” de ea.
    await ctx.db.models.Bid.create({ auctionId: auction.id, bidderId: bidders[1].id, amount: 1050, status: "ACCEPTED", seq: 9 });
    const res = await agents[0].post(`/api/auctions/${auction.id}/bids`).send({ amount: 1050 }).expect(409);
    assert.equal(res.body.error.code, "BID_TOO_LOW");
    const fresh = await ctx.db.models.Auction.findByPk(auction.id);
    assert.deepEqual([fresh.currentPrice, fresh.version], [1000, 2]); // tranzacția a fost anulată
    await ctx.db.models.Bid.destroy({ where: { auctionId: auction.id, seq: 9 } });
  });
});
