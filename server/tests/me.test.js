import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import request from "supertest";
import { createTestApp, createTestDatabase, createUser, loginAs } from "./helpers.js";
import { createRng, seedDatabase } from "../src/seed.js";

// „Ofertele mele” și „Licitațiile câștigate” (UC10), plus scriptul load/verify-invariants.js.
describe("datele proprii ale licitatorului", () => {
  let db;
  let app;
  let admin;
  let ana;
  let bogdan;
  let anaAgent;

  async function makeAuction(title, values) {
    const item = await db.models.Item.create({ title: `Obiect ${title}`, category: "arta", createdById: admin.id });
    return db.models.Auction.create({
      itemId: item.id, createdById: admin.id, startPrice: 100, minIncrement: 10, durationSec: 300,
      startsAt: new Date("2026-11-01T10:00:00Z"), endsAt: new Date("2026-11-01T10:05:00Z"),
      ...values,
    });
  }

  before(async () => {
    ({ db, app } = await createTestApp());
    admin = await createUser(db, { email: "organizator@test.ro", role: "admin" });
    ana = await createUser(db, { email: "ana@test.ro", displayName: "Ana" });
    bogdan = await createUser(db, { email: "bogdan@test.ro", displayName: "Bogdan" });
    anaAgent = await loginAs(app, "ana@test.ro");

    const ended = { status: "ENDED", outcome: "SOLD", endedAt: new Date("2026-11-01T10:05:00Z") };
    const won = await makeAuction("câștigat", { ...ended, currentPrice: 110, leaderId: ana.id, version: 4 });
    const lost = await makeAuction("pierdut", { ...ended, currentPrice: 120, leaderId: bogdan.id, version: 4 });
    const { Bid } = db.models;
    await Bid.bulkCreate([
      { auctionId: won.id, bidderId: bogdan.id, amount: 100, status: "ACCEPTED", seq: 2, createdAt: new Date("2026-11-01T10:01:00Z") },
      { auctionId: won.id, bidderId: ana.id, amount: 110, status: "ACCEPTED", seq: 3, createdAt: new Date("2026-11-01T10:02:00Z") },
      { auctionId: lost.id, bidderId: ana.id, amount: 110, status: "ACCEPTED", seq: 2, createdAt: new Date("2026-11-01T10:01:00Z") },
      { auctionId: lost.id, bidderId: bogdan.id, amount: 120, status: "ACCEPTED", seq: 3, createdAt: new Date("2026-11-01T10:02:00Z") },
      { auctionId: lost.id, bidderId: ana.id, amount: 115, status: "REJECTED", rejectReason: "BID_TOO_LOW", createdAt: new Date("2026-11-01T10:03:00Z") },
    ]);
  });

  after(() => db.cleanup());

  it("GET /api/me/bids: doar ofertele mele, cele mai noi primele, cu filtru de status", async () => {
    const res = await anaAgent.get("/api/me/bids").expect(200);
    assert.equal(res.body.meta.total, 3);
    assert.deepEqual(res.body.data.map((b) => [b.amount, b.status]), [[115, "REJECTED"], [110, "ACCEPTED"], [110, "ACCEPTED"]]);
    assert.ok(res.body.data.every((b) => b.auction.title.startsWith("Obiect")));
    assert.deepEqual(res.body.data.map((b) => b.auction.iAmLeading), [false, true, false]);

    const rejected = await anaAgent.get("/api/me/bids").query({ status: "REJECTED" }).expect(200);
    assert.deepEqual(rejected.body.data.map((b) => b.rejectReason), ["BID_TOO_LOW"]);
    await anaAgent.get("/api/me/bids").query({ bidderId: bogdan.id }).expect(400);
  });

  it("GET /api/me/wins: doar licitațiile încheiate în care sunt câștigător", async () => {
    const res = await anaAgent.get("/api/me/wins").expect(200);
    assert.equal(res.body.meta.total, 1);
    assert.equal(res.body.data[0].item.title, "Obiect câștigat");
    assert.deepEqual(res.body.data[0].winner, { id: ana.id, displayName: "Ana" });
  });

  it("organizatorul nu are „ofertele mele” (403); fără login → 401", async () => {
    const organizer = await loginAs(app, "organizator@test.ro");
    await organizer.get("/api/me/bids").expect(403);
    await organizer.get("/api/me/wins").expect(403);
    await request(app).get("/api/me/bids").expect(401);
  });
});

describe("load/verify-invariants.js", () => {
  const script = fileURLToPath(new URL("../../load/verify-invariants.js", import.meta.url));
  const run = (storage) => spawnSync(process.execPath, [script], { env: { ...process.env, DATABASE_FILE: storage }, encoding: "utf8" });

  it("iese cu 0 pe o bază corectă și cu 1 (cu lista încălcărilor) pe o bază coruptă", async () => {
    const db = await createTestDatabase();
    try {
      await seedDatabase(db, {
        now: new Date("2026-12-01T18:00:00.000Z"), rng: createRng(1), adminPassword: "a", bidderPassword: "b", bcryptCost: 4,
        counts: { bidders: 5, items: 10, active: 3, scheduled: 1, draft: 1, ended: 3, cancelled: 1 },
      });
      const ok = run(db.storage);
      assert.equal(ok.status, 0, ok.stderr);
      assert.match(ok.stdout, /Invariantele I1–I7 sunt respectate/);

      // Corupem prețul unei licitații cu oferte: I5 trebuie raportată.
      const bid = await db.models.Bid.findOne({ where: { status: "ACCEPTED" } });
      await db.models.Auction.update({ currentPrice: 1 }, { where: { id: bid.auctionId }, validate: false });
      const broken = run(db.storage);
      assert.equal(broken.status, 1);
      assert.match(broken.stderr, /I5: licitația/);
    } finally {
      await db.cleanup();
    }
  });
});
