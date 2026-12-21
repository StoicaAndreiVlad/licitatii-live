import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { UniqueConstraintError } from "sequelize";
import request from "supertest";
import { createTestApp, createUser, loginAs } from "./helpers.js";

// Catalogul și administrarea licitațiilor: AC1.2, AC1.3, AC5.1–AC5.4, I-AUC-1, I-AUC-3, I-LIST-1..4, I-PERM-1, I-PERM-4.
describe("licitații — catalog și administrare", () => {
  let db;
  let app;
  let admin;
  let ana;
  let organizer;
  let bidder;
  const fixtures = {};

  // Licitație creată direct în DB, cu obiectul ei.
  async function makeAuction(title, category, values) {
    const item = await db.models.Item.create({ title, category, createdById: admin.id });
    return db.models.Auction.create({
      itemId: item.id,
      createdById: admin.id,
      startPrice: 100,
      minIncrement: 10,
      durationSec: 300,
      ...values,
    });
  }

  before(async () => {
    ({ db, app } = await createTestApp());
    admin = await createUser(db, { email: "organizator@test.ro", role: "admin", displayName: "Organizator" });
    ana = await createUser(db, { email: "ana@test.ro", displayName: "Ana" });
    organizer = await loginAs(app, "organizator@test.ro");
    bidder = await loginAs(app, "ana@test.ro");

    const active = { status: "ACTIVE", version: 1, startsAt: new Date("2026-12-01T17:55:00Z") };
    fixtures.radio = await makeAuction("Radio vintage", "electronice", { ...active, endsAt: new Date("2026-12-01T18:10:00Z") });
    fixtures.tablou = await makeAuction("Tablou în ulei", "arta", {
      ...active,
      startPrice: 500,
      endsAt: new Date("2026-12-01T18:05:00Z"),
      currentPrice: 900,
      leaderId: ana.id,
      version: 3,
    });
    fixtures.acuarela = await makeAuction("Acuarelă", "arta", { ...active, startPrice: 300, endsAt: new Date("2026-12-01T18:20:00Z") });
    fixtures.draft = await makeAuction("Radio secret", "electronice", { status: "DRAFT" });
    fixtures.ended = await makeAuction("Atlas ilustrat", "carti", {
      status: "ENDED",
      outcome: "UNSOLD",
      version: 2,
      startsAt: new Date("2026-11-01T10:00:00Z"),
      endsAt: new Date("2026-11-01T10:05:00Z"),
      endedAt: new Date("2026-11-01T10:05:00Z"),
    });
  });

  after(() => db.cleanup());

  const ids = (res) => res.body.data.map((a) => a.id);

  it("I-LIST-1: filtrează după status, categorie, titlu și interval de preț", async () => {
    const active = await bidder.get("/api/auctions").query({ status: "ACTIVE" }).expect(200);
    assert.deepEqual(new Set(ids(active)), new Set([fixtures.radio.id, fixtures.tablou.id, fixtures.acuarela.id]));

    const art = await bidder.get("/api/auctions").query({ category: "arta" }).expect(200);
    assert.deepEqual(new Set(ids(art)), new Set([fixtures.tablou.id, fixtures.acuarela.id]));

    const radio = await organizer.get("/api/auctions").query({ q: "radio" }).expect(200);
    assert.deepEqual(new Set(ids(radio)), new Set([fixtures.radio.id, fixtures.draft.id]));

    // prețul afișat = currentPrice, altfel startPrice (900 pentru tablou, 300 acuarelă, 100 radio)
    const range = await bidder.get("/api/auctions").query({ minPrice: 200, maxPrice: 900 }).expect(200);
    assert.deepEqual(new Set(ids(range)), new Set([fixtures.tablou.id, fixtures.acuarela.id]));
  });

  it("I-LIST-2: ordonează după preț și termen, cu ordine stabilă", async () => {
    const byPrice = await bidder.get("/api/auctions").query({ status: "ACTIVE", sort: "-currentPrice" }).expect(200);
    assert.deepEqual(ids(byPrice), [fixtures.tablou.id, fixtures.acuarela.id, fixtures.radio.id]);

    const byEnd = await bidder.get("/api/auctions").query({ status: "ACTIVE", sort: "endsAt" }).expect(200);
    assert.deepEqual(ids(byEnd), [fixtures.tablou.id, fixtures.radio.id, fixtures.acuarela.id]);
  });

  it("I-LIST-3: paginile acoperă tot setul, fără duplicate, cu meta corect", async () => {
    const seen = [];
    for (let page = 1; page <= 2; page += 1) {
      const res = await organizer.get("/api/auctions").query({ page, limit: 3, sort: "endsAt" }).expect(200);
      assert.deepEqual(res.body.meta, { page, limit: 3, total: 5, totalPages: 2 });
      seen.push(...ids(res));
    }
    assert.equal(seen.length, 5);
    assert.equal(new Set(seen).size, 5);
  });

  it("I-LIST-4: parametrii invalizi → 400 VALIDATION_ERROR", async () => {
    const invalid = [
      { limit: 0 }, { limit: 500 }, { page: -1 }, { sort: "passwordHash" }, { status: "FOO" },
      { category: "masini" }, { minPrice: "ieftin" }, { minPrice: 500, maxPrice: 100 }, { leaderId: 1 },
    ];
    for (const query of invalid) {
      const res = await bidder.get("/api/auctions").query(query).expect(400);
      assert.equal(res.body.error.code, "VALIDATION_ERROR", JSON.stringify(query));
    }
  });

  it("I-PERM-4: licitatorii nu văd licitații DRAFT, nici prin filtru, nici prin id", async () => {
    const all = await bidder.get("/api/auctions").query({ limit: 50 }).expect(200);
    assert.equal(ids(all).includes(fixtures.draft.id), false);
    const drafts = await bidder.get("/api/auctions").query({ status: "DRAFT" }).expect(200);
    assert.deepEqual(drafts.body.data, []);
    await bidder.get(`/api/auctions/${fixtures.draft.id}`).expect(404);

    const forAdmin = await organizer.get(`/api/auctions/${fixtures.draft.id}`).expect(200);
    assert.equal(forAdmin.body.data.auction.status, "DRAFT");
  });

  it("GET /api/auctions/:id întoarce instantaneul cu ora serverului, fără date sensibile", async () => {
    const res = await bidder.get(`/api/auctions/${fixtures.tablou.id}`).expect(200);
    const { auction, serverNow } = res.body.data;
    assert.equal(serverNow, "2026-12-01T18:00:00.000Z");
    assert.equal(auction.version, 3);
    assert.equal(auction.minNextBid, 910);
    assert.deepEqual(auction.leader, { id: ana.id, displayName: "Ana" });
    assert.equal(auction.item.title, "Tablou în ulei");
    const text = JSON.stringify(res.body);
    assert.equal(text.includes("ana@test.ro"), false);
    assert.equal(text.includes("passwordHash"), false);
    await bidder.get("/api/auctions/999999").expect(404);
    await bidder.get("/api/auctions/0").expect(400);
  });

  it("AC1.1/AC1.2: organizatorul creează o licitație DRAFT; parametrii invalizi → 400 fără persistență", async () => {
    const item = await db.models.Item.create({ title: "Comodă veche", category: "mobilier", createdById: admin.id });
    const before = await db.models.Auction.count();
    const invalid = [
      { itemId: item.id, startPrice: 0, minIncrement: 10, durationSec: 300 },
      { itemId: item.id, startPrice: 100, minIncrement: -5, durationSec: 300 },
      { itemId: item.id, startPrice: 100, minIncrement: 10, durationSec: 29 },
      { itemId: item.id, startPrice: 100, minIncrement: 10, durationSec: 7 * 24 * 3600 + 1 },
      { itemId: item.id, startPrice: "100", minIncrement: 10, durationSec: 300 },
      { itemId: item.id, startPrice: 100.5, minIncrement: 10, durationSec: 300 },
      { itemId: item.id, startPrice: 100, minIncrement: 10, durationSec: 300, status: "ACTIVE" },
      { itemId: item.id, minIncrement: 10, durationSec: 300 }, // startPrice lipsă
    ];
    for (const body of invalid) {
      const res = await organizer.post("/api/auctions").send(body).expect(400);
      assert.equal(res.body.error.code, "VALIDATION_ERROR");
    }
    assert.equal(await db.models.Auction.count(), before);

    await organizer.post("/api/auctions").send({ itemId: 999999, startPrice: 100, minIncrement: 10, durationSec: 300 }).expect(404);

    const created = await organizer
      .post("/api/auctions")
      .send({ itemId: item.id, startPrice: 100, minIncrement: 10, durationSec: 300 })
      .expect(201);
    const { auction } = created.body.data;
    assert.equal(auction.status, "DRAFT");
    assert.equal(auction.version, 0);
    assert.equal(auction.minNextBid, 100);
    assert.equal(created.headers.location, `/api/auctions/${auction.id}`);

    const itemView = await organizer.get(`/api/items/${item.id}`).expect(200);
    assert.equal(itemView.body.data.currentAuction.id, auction.id);
    const forBidder = await bidder.get(`/api/items/${item.id}`).expect(200);
    assert.equal(forBidder.body.data.currentAuction, null); // DRAFT ascuns
  });

  it("I-AUC-1 / AC1.3: a doua licitație nefinalizată pentru același obiect → 409 (și în DB)", async () => {
    const res = await organizer
      .post("/api/auctions")
      .send({ itemId: fixtures.radio.itemId, startPrice: 100, minIncrement: 10, durationSec: 300 })
      .expect(409);
    assert.equal(res.body.error.code, "ITEM_HAS_OPEN_AUCTION");

    await assert.rejects(
      db.models.Auction.create({ itemId: fixtures.radio.itemId, createdById: admin.id, startPrice: 1, minIncrement: 1, durationSec: 60 }),
      UniqueConstraintError,
    );

    // Pentru un obiect cu licitația încheiată se poate crea o licitație nouă.
    await organizer
      .post("/api/auctions")
      .send({ itemId: fixtures.ended.itemId, startPrice: 50, minIncrement: 5, durationSec: 60 })
      .expect(201);
  });

  it("I-AUC-3: parametrii se modifică doar în DRAFT", async () => {
    const res = await organizer.patch(`/api/auctions/${fixtures.draft.id}`).send({ startPrice: 250, durationSec: 600 }).expect(200);
    assert.equal(res.body.data.auction.startPrice, 250);
    assert.equal(res.body.data.auction.durationSec, 600);

    const locked = await organizer.patch(`/api/auctions/${fixtures.radio.id}`).send({ startPrice: 1 }).expect(409);
    assert.equal(locked.body.error.code, "AUCTION_NOT_EDITABLE");
    assert.equal((await db.models.Auction.findByPk(fixtures.radio.id)).startPrice, 100);

    await organizer.patch(`/api/auctions/${fixtures.draft.id}`).send({}).expect(400);
    await organizer.patch(`/api/auctions/${fixtures.draft.id}`).send({ itemId: 1 }).expect(400);
    await organizer.patch("/api/auctions/999999").send({ startPrice: 5 }).expect(404);
  });

  it("I-PERM-1: un licitator nu poate crea sau modifica licitații; fără login → 401", async () => {
    const before = await db.models.Auction.count();
    await bidder.post("/api/auctions").send({ itemId: fixtures.draft.itemId, startPrice: 1, minIncrement: 1, durationSec: 60 }).expect(403);
    await bidder.patch(`/api/auctions/${fixtures.draft.id}`).send({ startPrice: 1 }).expect(403);
    assert.equal(await db.models.Auction.count(), before);
    await request(app).get("/api/auctions").expect(401);
  });
});
