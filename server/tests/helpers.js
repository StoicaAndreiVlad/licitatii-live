import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import { createTestClock } from "../src/clock.js";
import { createDatabase } from "../src/db.js";

// Fiecare test primește propria bază SQLite temporară → teste independente, rulabile în paralel.
export async function createTestDatabase() {
  const storage = path.join(os.tmpdir(), `licitatii-test-${randomUUID()}.sqlite`);
  const db = await createDatabase({ storage });
  return {
    ...db,
    storage,
    async cleanup() {
      await db.close();
      await Promise.all(["", "-wal", "-shm"].map((suffix) => rm(storage + suffix, { force: true })));
    },
  };
}

export const silentLogger = { error() {} };

export const TEST_JWT_SECRET = "secret-de-test-cu-cel-putin-32-de-caractere";
export const TEST_PASSWORD = "Parola#Test2026";

// Aplicația completă peste o bază temporară, cu ceas controlabil și bcrypt rapid (cost 4).
// `events` permite testelor să verifice ce evenimente live au fost emise.
export async function createTestApp(options = {}) {
  const db = await createTestDatabase();
  const clock = createTestClock("2026-12-01T18:00:00.000Z");
  const events = new EventEmitter();
  const app = createApp({
    db,
    clock,
    events,
    logger: silentLogger,
    jwtSecret: TEST_JWT_SECRET,
    bcryptCost: 4,
    loginLimit: 1000,
    ...options,
  });
  return { db, clock, events, app };
}

export async function createUser(db, { email, role = "bidder", displayName = "Utilizator test", password = TEST_PASSWORD }) {
  const passwordHash = await bcrypt.hash(password, 4);
  return db.models.User.create({ email, role, displayName, passwordHash });
}

// Un „agent” supertest păstrează cookie-ul primit la login pentru cererile următoare.
export async function loginAs(app, email, password = TEST_PASSWORD) {
  const agent = request.agent(app);
  await agent.post("/api/auth/login").send({ email, password }).expect(200);
  return agent;
}
