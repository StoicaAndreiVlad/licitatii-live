import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import jwt from "jsonwebtoken";
import request from "supertest";
import { createTestApp, createUser, loginAs, TEST_JWT_SECRET, TEST_PASSWORD } from "./helpers.js";

// I-AUTH-1..5, I-PERM-3 și verificările de bază de securitate (docs/testing.md §2.2).
describe("autentificare", () => {
  let db;
  let app;

  before(async () => {
    ({ db, app } = await createTestApp());
    await createUser(db, { email: "organizator@test.ro", role: "admin", displayName: "Organizator" });
  });

  after(() => db.cleanup());

  it("I-AUTH-1: register → login → me, cu cookie httpOnly și fără passwordHash", async () => {
    const registered = await request(app)
      .post("/api/auth/register")
      .send({ email: "  Ana@Test.RO ", password: "parola-ana-1", displayName: "Ana" })
      .expect(201);
    assert.deepEqual(registered.body.data.user, { id: registered.body.data.user.id, email: "ana@test.ro", displayName: "Ana", role: "bidder" });

    const login = await request(app).post("/api/auth/login").send({ email: "ana@test.ro", password: "parola-ana-1" }).expect(200);
    const cookie = login.headers["set-cookie"][0];
    assert.match(cookie, /^token=/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.equal(JSON.stringify(login.body).includes("passwordHash"), false);

    const me = await request(app).get("/api/auth/me").set("Cookie", cookie).expect(200);
    assert.equal(me.body.data.user.email, "ana@test.ro");
    assert.equal(me.body.data.user.passwordHash, undefined);
  });

  it("I-AUTH-2: parolă greșită și e-mail inexistent dau același 401", async () => {
    await createUser(db, { email: "bogdan@test.ro" });
    const wrong = await request(app).post("/api/auth/login").send({ email: "bogdan@test.ro", password: "gresita-123" }).expect(401);
    const missing = await request(app).post("/api/auth/login").send({ email: "nimeni@test.ro", password: "gresita-123" }).expect(401);
    assert.equal(wrong.body.error.code, "INVALID_CREDENTIALS");
    assert.deepEqual(wrong.body, missing.body);
  });

  it("I-AUTH-3: e-mail deja folosit → 409 EMAIL_TAKEN", async () => {
    await createUser(db, { email: "dublura@test.ro" });
    const res = await request(app)
      .post("/api/auth/register")
      .send({ email: "DUBLURA@test.ro", password: "parola-noua-1", displayName: "Dublură" })
      .expect(409);
    assert.equal(res.body.error.code, "EMAIL_TAKEN");
  });

  it("I-AUTH-4: înregistrarea nu poate crea un organizator (câmpul role este respins)", async () => {
    const res = await request(app)
      .post("/api/auth/register")
      .send({ email: "hacker@test.ro", password: "parola-hacker", displayName: "Hacker", role: "admin" })
      .expect(400);
    assert.equal(res.body.error.code, "VALIDATION_ERROR");
    assert.equal(res.body.error.details.field, "role");
    assert.equal(await db.models.User.count({ where: { email: "hacker@test.ro" } }), 0);
  });

  it("I-AUTH-5: parola este salvată doar ca hash bcrypt", async () => {
    await request(app)
      .post("/api/auth/register")
      .send({ email: "hash@test.ro", password: "parola-in-clar", displayName: "Hash" })
      .expect(201);
    const user = await db.models.User.unscoped().findOne({ where: { email: "hash@test.ro" } });
    assert.notEqual(user.passwordHash, "parola-in-clar");
    assert.match(user.passwordHash, /^\$2[aby]\$/);
  });

  it("validează datele de înregistrare", async () => {
    const cases = [
      [{ email: "fara-arond", password: "parola-buna", displayName: "Ion" }, "email"],
      [{ email: "ion@test.ro", password: "scurta", displayName: "Ion" }, "password"],
      [{ email: "ion@test.ro", password: "parola-buna", displayName: "I" }, "displayName"],
      [{ email: "ion@test.ro", password: 12345678, displayName: "Ion" }, "password"],
      [{ password: "parola-buna", displayName: "Ion" }, "email"],
    ];
    for (const [body, field] of cases) {
      const res = await request(app).post("/api/auth/register").send(body).expect(400);
      assert.equal(res.body.error.code, "VALIDATION_ERROR");
      const fields = res.body.error.details.fields ?? [res.body.error.details.field];
      assert.ok(fields.includes(field), `câmpul ${field} ar trebui semnalat`);
    }
    await request(app).post("/api/auth/register").send([1, 2]).expect(400);
    await request(app).post("/api/auth/login").send({ email: "ion@test.ro" }).expect(400);
  });

  it("I-PERM-3: fără cookie sau cu token invalid → 401", async () => {
    const missing = await request(app).get("/api/auth/me").expect(401);
    assert.equal(missing.body.error.code, "UNAUTHENTICATED");
    await request(app).get("/api/auth/me").set("Cookie", "token=abc.def.ghi").expect(401);

    const forged = jwt.sign({ sub: "1", role: "admin" }, "alt-secret-cu-cel-putin-32-de-caractere!!");
    await request(app).get("/api/auth/me").set("Cookie", `token=${forged}`).expect(401);

    const expired = jwt.sign({ sub: "1", role: "admin" }, TEST_JWT_SECRET, { expiresIn: -10 });
    await request(app).get("/api/auth/me").set("Cookie", `token=${expired}`).expect(401);

    const deleted = jwt.sign({ sub: "9999", role: "admin" }, TEST_JWT_SECRET);
    await request(app).get("/api/auth/me").set("Cookie", `token=${deleted}`).expect(401);
  });

  it("logout șterge cookie-ul", async () => {
    const agent = await loginAs(app, "organizator@test.ro");
    await agent.get("/api/auth/me").expect(200);
    const res = await agent.post("/api/auth/logout").expect(204);
    assert.match(res.headers["set-cookie"][0], /token=;/);
    await agent.get("/api/auth/me").expect(401);
  });

  it("un corp care nu este JSON este respins cu 415 (protecție CSRF)", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .type("form")
      .send(`email=organizator@test.ro&password=${TEST_PASSWORD}`)
      .expect(415);
    assert.equal(res.body.error.code, "UNSUPPORTED_MEDIA_TYPE");
  });

  it("limitează încercările de autentificare (429)", async () => {
    const limited = await createTestApp({ loginLimit: 3 });
    try {
      for (let i = 0; i < 3; i += 1) {
        await request(limited.app).post("/api/auth/login").send({ email: "x@test.ro", password: "gresita-123" }).expect(401);
      }
      const res = await request(limited.app).post("/api/auth/login").send({ email: "x@test.ro", password: "gresita-123" }).expect(429);
      assert.equal(res.body.error.code, "RATE_LIMITED");
    } finally {
      await limited.db.cleanup();
    }
  });

  it("trimite antete de securitate (helmet)", async () => {
    const res = await request(app).get("/api/health").expect(200);
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.ok(res.headers["content-security-policy"]);
  });
});
