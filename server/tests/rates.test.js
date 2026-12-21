import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import request from "supertest";
import { createTestClock } from "../src/clock.js";
import { createRatesService, createSimulatedFetch } from "../src/rates.js";
import { createTestApp, createUser, loginAs } from "./helpers.js";

describe("curs valutar — serviciul", () => {
  // furnizor fals care răspunde pe rând după lista de moduri (ok, error, timeout...)
  function scriptedFetch(modes) {
    const calls = [];
    const fetchFn = async (url, options) => {
      calls.push(url);
      return createSimulatedFetch(modes[Math.min(calls.length - 1, modes.length - 1)])(url, options);
    };
    return { fetchFn, calls };
  }

  it("răspuns corect → cursul, cu sursa și momentul obținerii", async () => {
    const clock = createTestClock("2026-12-01T18:00:00.000Z");
    const { fetchFn, calls } = scriptedFetch(["ok"]);
    const service = createRatesService({ provider: "frankfurter", baseUrl: "https://curs.test", clock, fetchFn });
    const result = await service.getRates();
    assert.deepEqual(result, {
      base: "RON", rates: { EUR: 0.2011, USD: 0.2117 }, fetchedAt: "2026-12-01T18:00:00.000Z", source: "frankfurter", stale: false,
    });
    assert.deepEqual(calls, ["https://curs.test/latest?from=RON&to=EUR,USD"]);
  });

  it("păstrează rezultatul în cache o oră", async () => {
    const clock = createTestClock("2026-12-01T18:00:00.000Z");
    const { fetchFn, calls } = scriptedFetch(["ok"]);
    const service = createRatesService({ clock, fetchFn });
    await service.getRates();
    // la 59 de minute încă folosim cache-ul
    clock.advance(59 * 60 * 1000);
    await service.getRates();
    assert.equal(calls.length, 1);
    // după încă 2 minute a trecut o oră, deci cerem din nou
    clock.advance(2 * 60 * 1000);
    const refreshed = await service.getRates();
    assert.equal(calls.length, 2);
    assert.equal(refreshed.fetchedAt, "2026-12-01T19:01:00.000Z");
  });

  // aceleași teste pentru fiecare fel de defecțiune a furnizorului
  for (const mode of ["error", "timeout", "malformed"]) {
    it(`furnizor indisponibil (${mode}) după un răspuns bun → ultima valoare, cu stale: true`, async () => {
      const clock = createTestClock("2026-12-01T18:00:00.000Z");
      const { fetchFn } = scriptedFetch(["ok", mode]);
      const service = createRatesService({ clock, fetchFn, timeoutMs: 50 });
      await service.getRates();
      clock.advance(2 * 60 * 60 * 1000);
      const stale = await service.getRates();
      assert.equal(stale.stale, true);
      assert.equal(stale.fetchedAt, "2026-12-01T18:00:00.000Z");
      assert.deepEqual(stale.rates, { EUR: 0.2011, USD: 0.2117 });
    });

    it(`furnizor indisponibil (${mode}) fără cache → 503 RATES_UNAVAILABLE`, async () => {
      const service = createRatesService({ clock: createTestClock(), fetchFn: createSimulatedFetch(mode), timeoutMs: 50 });
      await assert.rejects(service.getRates(), (error) => error.status === 503 && error.code === "RATES_UNAVAILABLE");
    });
  }

  it("respinge un răspuns cu valori lipsă sau negative", async () => {
    const fetchFn = async () => Response.json({ base: "RON", rates: { EUR: -1 } });
    const service = createRatesService({ clock: createTestClock(), fetchFn });
    await assert.rejects(service.getRates(), (error) => error.code === "RATES_UNAVAILABLE");
  });
});

describe("curs valutar — GET /api/rates", () => {
  let db;
  let app;
  let agent;

  before(async () => {
    ({ db, app } = await createTestApp());
    await createUser(db, { email: "ana@test.ro" });
    agent = await loginAs(app, "ana@test.ro");
  });

  after(() => db.cleanup());

  it("întoarce cursul din simulator (implicit) și filtrează monedele cerute", async () => {
    const all = await agent.get("/api/rates").expect(200);
    assert.deepEqual(all.body.data.rates, { EUR: 0.2011, USD: 0.2117 });
    assert.equal(all.body.data.source, "simulator");

    const eur = await agent.get("/api/rates").query({ base: "RON", symbols: "EUR" }).expect(200);
    assert.deepEqual(eur.body.data.rates, { EUR: 0.2011 });
  });

  it("validează parametrii și cere autentificare", async () => {
    await agent.get("/api/rates").query({ base: "EUR" }).expect(400);
    await agent.get("/api/rates").query({ symbols: "GBP" }).expect(400);
    await agent.get("/api/rates").query({ symbols: "" }).expect(400);
    await agent.get("/api/rates").query({ amount: 5 }).expect(400);
    await request(app).get("/api/rates").expect(401);
  });

  it("furnizor căzut și fără cache → 503 în formatul unic de eroare", async () => {
    const broken = await createTestApp({
      rates: createRatesService({ clock: createTestClock(), fetchFn: createSimulatedFetch("error") }),
    });
    try {
      await createUser(broken.db, { email: "ion@test.ro" });
      const ion = await loginAs(broken.app, "ion@test.ro");
      const res = await ion.get("/api/rates").expect(503);
      assert.equal(res.body.error.code, "RATES_UNAVAILABLE");
    } finally {
      await broken.db.cleanup();
    }
  });
});
