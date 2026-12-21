import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import request from "supertest";
import { createTestApp, createUser, loginAs } from "./helpers.js";

// I-ITEM-1, I-PERM-1 (obiecte), I-LIST pentru colecția de obiecte.
describe("obiecte", () => {
  let db;
  let app;
  let admin;
  let organizer;
  let bidder;

  before(async () => {
    ({ db, app } = await createTestApp());
    admin = await createUser(db, { email: "organizator@test.ro", role: "admin", displayName: "Organizator" });
    await createUser(db, { email: "ana@test.ro", displayName: "Ana" });
    organizer = await loginAs(app, "organizator@test.ro");
    bidder = await loginAs(app, "ana@test.ro");
  });

  after(() => db.cleanup());

  it("I-ITEM-1: organizatorul creează, citește, modifică și șterge un obiect", async () => {
    const created = await organizer
      .post("/api/items")
      .send({ title: "  Vază de porțelan ", description: "Fictivă", category: "altele", imageUrl: "https://example.com/vaza.png" })
      .expect(201);
    const { item } = created.body.data;
    assert.equal(item.title, "Vază de porțelan");
    assert.equal(created.headers.location, `/api/items/${item.id}`);

    const read = await bidder.get(`/api/items/${item.id}`).expect(200);
    assert.equal(read.body.data.item.category, "altele");

    const patched = await organizer.patch(`/api/items/${item.id}`).send({ title: "Vază chinezească", imageUrl: null }).expect(200);
    assert.equal(patched.body.data.item.title, "Vază chinezească");
    assert.equal(patched.body.data.item.imageUrl, null);

    await organizer.delete(`/api/items/${item.id}`).expect(204);
    await organizer.get(`/api/items/${item.id}`).expect(404);
  });

  it("I-ITEM-1: un obiect cu licitații nu poate fi șters (409 ITEM_IN_USE)", async () => {
    const item = await db.models.Item.create({ title: "Ceas de buzunar", category: "colectii", createdById: admin.id });
    await db.models.Auction.create({ itemId: item.id, createdById: admin.id, startPrice: 100, minIncrement: 10, durationSec: 300 });
    const res = await organizer.delete(`/api/items/${item.id}`).expect(409);
    assert.equal(res.body.error.code, "ITEM_IN_USE");
    assert.ok(await db.models.Item.findByPk(item.id));
  });

  it("I-PERM-1: un licitator nu poate crea, modifica sau șterge obiecte", async () => {
    const item = await db.models.Item.create({ title: "Atlas ilustrat", category: "carti", createdById: admin.id });
    const before = await db.models.Item.count();
    const res = await bidder.post("/api/items").send({ title: "Obiect nou" }).expect(403);
    assert.equal(res.body.error.code, "FORBIDDEN");
    await bidder.patch(`/api/items/${item.id}`).send({ title: "Schimbat" }).expect(403);
    await bidder.delete(`/api/items/${item.id}`).expect(403);
    assert.equal(await db.models.Item.count(), before);
    assert.equal((await db.models.Item.findByPk(item.id)).title, "Atlas ilustrat");
  });

  it("I-PERM-3: fără autentificare → 401", async () => {
    await request(app).get("/api/items").expect(401);
    await request(app).post("/api/items").send({ title: "Ceva" }).expect(401);
  });

  it("validează datele obiectului", async () => {
    const invalid = [
      { title: "ab" },
      { title: "Titlu bun", category: "masini" },
      { title: "Titlu bun", imageUrl: "javascript:alert(1)" },
      { title: "Titlu bun", createdById: 99 },
      { description: "fără titlu" },
      { title: 123 },
    ];
    for (const body of invalid) {
      const res = await organizer.post("/api/items").send(body).expect(400);
      assert.equal(res.body.error.code, "VALIDATION_ERROR");
    }
    await organizer.get("/api/items/abc").expect(400);
    await organizer.get("/api/items/999999").expect(404);
    await organizer.patch("/api/items/999999").send({ title: "Nu există" }).expect(404);
    await organizer.delete("/api/items/999999").expect(404);
  });

  it("filtrează, ordonează și paginează lista de obiecte", async () => {
    const fresh = await createTestApp();
    try {
      const owner = await createUser(fresh.db, { email: "org@test.ro", role: "admin" });
      const titles = ["Lampă de birou", "Lampă art deco", "Comodă", "Oglindă", "Lampă cu abajur"];
      for (const [index, title] of titles.entries()) {
        await fresh.db.models.Item.create({ title, category: index % 2 === 0 ? "mobilier" : "arta", createdById: owner.id });
      }
      const agent = await loginAs(fresh.app, "org@test.ro");

      const lamps = await agent.get("/api/items").query({ q: "LAMPĂ", sort: "title" }).expect(200);
      assert.deepEqual(lamps.body.data.map((i) => i.title), ["Lampă art deco", "Lampă cu abajur", "Lampă de birou"]);

      const furniture = await agent.get("/api/items").query({ category: "mobilier" }).expect(200);
      assert.equal(furniture.body.meta.total, 3);

      const seen = [];
      for (let page = 1; page <= 3; page += 1) {
        const res = await agent.get("/api/items").query({ page, limit: 2, sort: "-title" }).expect(200);
        assert.deepEqual(res.body.meta, { page, limit: 2, total: 5, totalPages: 3 });
        seen.push(...res.body.data.map((i) => i.id));
      }
      assert.equal(new Set(seen).size, 5);

      for (const query of [{ limit: 0 }, { limit: 51 }, { page: 0 }, { sort: "passwordHash" }, { category: "x" }, { culoare: "rosu" }]) {
        const res = await agent.get("/api/items").query(query).expect(400);
        assert.equal(res.body.error.code, "VALIDATION_ERROR");
      }
      await agent.get("/api/items?page=1&page=2").expect(400);
    } finally {
      await fresh.db.cleanup();
    }
  });
});
