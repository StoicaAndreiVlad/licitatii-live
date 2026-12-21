import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { after, before, describe, it } from "node:test";
import { createTestDatabase } from "./helpers.js";

// De ce avem nevoie de coadă (ADR-0002): pe SQLite, tranzacțiile IMMEDIATE simultane se ciocnesc.
describe("tranzacții de scriere (coadă)", () => {
  let db;
  let admin;

  before(async () => {
    db = await createTestDatabase();
    admin = await db.models.User.create({ email: "org@test.ro", displayName: "Organizator", passwordHash: "$2b$04$x", role: "admin" });
  });

  after(() => db.cleanup());

  // O tranzacție care ține lock-ul de scriere câteva milisecunde, ca o ofertă sub sarcină.
  const slowWrite = (index) => async (transaction) => {
    await db.models.Item.create({ title: `Obiect ${index}`, createdById: admin.id }, { transaction });
    await sleep(50);
  };

  it("fără coadă: 20 de tranzacții IMMEDIATE simultane → unele eșuează cu SQLITE_BUSY", async (t) => {
    t.mock.method(console, "warn", () => {}); // Sequelize anunță în consolă fiecare rollback eșuat
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) => db.sequelize.transaction(slowWrite(i))),
    );
    const failed = results.filter((r) => r.status === "rejected");
    assert.ok(failed.length > 0, "cel puțin o tranzacție ar trebui să eșueze");
    assert.ok(failed.every((r) => /SQLITE_BUSY/.test(r.reason.message)));
  });

  it("cu writeTransaction: toate reușesc, în ordinea sosirii", async () => {
    const order = [];
    await Promise.all(Array.from({ length: 20 }, (_, i) => db.writeTransaction(async (transaction) => {
      order.push(i);
      await slowWrite(`coadă ${i}`)(transaction);
    })));
    assert.deepEqual(order, Array.from({ length: 20 }, (_, i) => i));
    assert.equal(await db.models.Item.count({ where: { title: [...Array(20).keys()].map((i) => `Obiect coadă ${i}`) } }), 20);
  });

  it("o tranzacție eșuată este anulată (rollback) și nu blochează coada", async () => {
    const failing = db.writeTransaction(async (transaction) => {
      await db.models.Item.create({ title: "Anulat", createdById: admin.id }, { transaction });
      throw new Error("eroare simulată");
    });
    const next = db.writeTransaction((transaction) => db.models.Item.create({ title: "După eroare", createdById: admin.id }, { transaction }));
    await assert.rejects(failing, /eroare simulată/);
    await next;
    assert.equal(await db.models.Item.count({ where: { title: "Anulat" } }), 0);
    assert.equal(await db.models.Item.count({ where: { title: "După eroare" } }), 1);
  });
});
