import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { after, before, describe, it } from "node:test";
import jwt from "jsonwebtoken";
import { readCookie } from "../src/realtime.js";
import { createUser, loginAs, TEST_JWT_SECRET } from "./helpers.js";
import { collect, connectClient, emitWithAck, nextEvent, startRealtimeServer, tokenFor } from "./realtime-helpers.js";

describe("pachetul RTM — gateway Socket.IO", () => {
  let server;
  let admin;
  let ana;
  let bogdan;
  let anaAgent;
  let organizer;
  const sockets = [];

  async function makeAuction(values = {}) {
    const item = await server.db.models.Item.create({ title: `Obiect ${Math.random()}`, category: "arta", createdById: admin.id });
    return server.db.models.Auction.create({
      itemId: item.id, createdById: admin.id, startPrice: 100, minIncrement: 10, durationSec: 300,
      status: "ACTIVE", version: 1, startsAt: new Date("2026-12-01T17:59:00.000Z"), endsAt: new Date("2026-12-01T18:30:00.000Z"),
      ...values,
    });
  }

  async function client(user) {
    const socket = await connectClient(server.baseUrl, user ? tokenFor(user) : null);
    sockets.push(socket);
    return socket;
  }

  before(async () => {
    server = await startRealtimeServer();
    admin = await createUser(server.db, { email: "organizator@test.ro", role: "admin", displayName: "Organizator" });
    ana = await createUser(server.db, { email: "ana@test.ro", displayName: "Ana" });
    bogdan = await createUser(server.db, { email: "bogdan@test.ro", displayName: "Bogdan" });
    anaAgent = await loginAs(server.app, "ana@test.ro");
    organizer = await loginAs(server.app, "organizator@test.ro");
  });

  after(async () => {
    for (const socket of sockets) socket.close();
    await server.stop();
  });

  it("RTM-4: conexiunea fără cookie sau cu token invalid/expirat este refuzată", async () => {
    // fără cookie, cu token expirat și cu token semnat cu alt secret: toate sunt refuzate
    await assert.rejects(connectClient(server.baseUrl, null), { message: "UNAUTHENTICATED" });
    const expired = jwt.sign({ sub: String(ana.id), role: "bidder" }, TEST_JWT_SECRET, { expiresIn: -1 });
    await assert.rejects(connectClient(server.baseUrl, expired), { message: "UNAUTHENTICATED" });
    const forged = jwt.sign({ sub: String(admin.id), role: "admin" }, "alt-secret-cu-cel-putin-32-de-caractere!!");
    await assert.rejects(connectClient(server.baseUrl, forged), { message: "UNAUTHENTICATED" });
  });

  it("RTM-5: un licitator nu poate urmări o licitație DRAFT; organizatorul poate", async () => {
    // licitatorul nu are voie în camera unei licitații DRAFT, organizatorul are
    const draft = await makeAuction({ status: "DRAFT", version: 0, startsAt: null, endsAt: null });
    const anaSocket = await client(ana);
    assert.deepEqual(await emitWithAck(anaSocket, "auction:join", { auctionId: draft.id }), { ok: false, error: { code: "NOT_FOUND" } });
    assert.deepEqual(await emitWithAck(anaSocket, "auction:join", { auctionId: 999999 }), { ok: false, error: { code: "NOT_FOUND" } });
    assert.deepEqual(await emitWithAck(anaSocket, "auction:join", { auctionId: "abc" }), { ok: false, error: { code: "VALIDATION_ERROR" } });

    const adminSocket = await client(admin);
    const reply = await emitWithAck(adminSocket, "auction:join", { auctionId: draft.id });
    assert.equal(reply.ok, true);
    assert.equal(reply.snapshot.status, "DRAFT");
  });

  it("intrarea în cameră întoarce instantaneul pentru reducerul din client", async () => {
    const auction = await makeAuction({ currentPrice: 150, leaderId: bogdan.id, version: 3 });
    const anaSocket = await client(ana);
    const { ok, snapshot } = await emitWithAck(anaSocket, "auction:join", { auctionId: auction.id });
    assert.equal(ok, true);
    assert.deepEqual(
      { type: snapshot.type, version: snapshot.version, status: snapshot.status, currentPrice: snapshot.currentPrice, minNextBid: snapshot.minNextBid },
      { type: "snapshot", version: 3, status: "ACTIVE", currentPrice: 150, minNextBid: 160 },
    );
    assert.deepEqual(snapshot.leader, { id: bogdan.id, displayName: "Bogdan" });
    assert.equal(snapshot.serverTime, "2026-12-01T18:00:00.000Z");
    assert.equal(JSON.stringify(snapshot).includes("@test.ro"), false);
  });

  it("AC2.1: o ofertă acceptată ajunge la toți abonații licitației, fără refresh, și în lobby", async () => {
    const auction = await makeAuction();
    const other = await makeAuction();
    const anaSocket = await client(ana);
    const bogdanSocket = await client(bogdan);
    const outsider = await client(bogdan);
    const lobby = await client(admin);
    await emitWithAck(anaSocket, "auction:join", { auctionId: auction.id });
    await emitWithAck(bogdanSocket, "auction:join", { auctionId: auction.id });
    await emitWithAck(outsider, "auction:join", { auctionId: other.id });
    await emitWithAck(lobby, "lobby:join");
    const outsiderEvents = collect(outsider, "bid:accepted");

    // pregătim așteptarea evenimentelor, apoi trimitem oferta prin REST
    const waits = [nextEvent(anaSocket, "bid:accepted"), nextEvent(bogdanSocket, "bid:accepted"), nextEvent(lobby, "lobby:auction")];
    await anaAgent.post(`/api/auctions/${auction.id}/bids`).send({ amount: 120 }).expect(201);
    const [forAna, forBogdan, forLobby] = await Promise.all(waits);

    assert.deepEqual(forAna, forBogdan);
    assert.equal(forAna.seq, 2);
    assert.equal(forAna.currentPrice, 120);
    assert.equal(forAna.minNextBid, 130);
    assert.deepEqual(forAna.leader, { id: ana.id, displayName: "Ana" });
    assert.deepEqual(forLobby, { auctionId: auction.id, seq: 2, status: "ACTIVE", currentPrice: 120, endsAt: auction.endsAt.toISOString() });
    await sleep(50);
    assert.deepEqual(outsiderEvents, []);
  });

  it("RTM-7: o ofertă respinsă nu produce niciun eveniment", async () => {
    const auction = await makeAuction({ currentPrice: 200, leaderId: bogdan.id, version: 2 });
    const watcher = await client(bogdan);
    await emitWithAck(watcher, "auction:join", { auctionId: auction.id });
    const received = collect(watcher, "bid:accepted");
    // oferta e prea mică (409): nu trebuie să plece niciun eveniment
    await anaAgent.post(`/api/auctions/${auction.id}/bids`).send({ amount: 205 }).expect(409);
    await sleep(100);
    assert.deepEqual(received, []);
  });

  it("RTM-6: mesajele „de scriere” trimise de client sunt ignorate", async () => {
    const auction = await makeAuction();
    const attacker = await client(ana);
    const watcher = await client(bogdan);
    await emitWithAck(attacker, "auction:join", { auctionId: auction.id });
    await emitWithAck(watcher, "auction:join", { auctionId: auction.id });
    const received = collect(watcher, "bid:accepted");

    // clientul încearcă să trimită evenimente false; serverul trebuie să le ignore
    attacker.emit("bid:accepted", { auctionId: auction.id, seq: 99, currentPrice: 1 });
    attacker.emit("bid:place", { auctionId: auction.id, amount: 1_000_000 });
    attacker.emit("auction:status", { auctionId: auction.id, status: "ENDED" });
    await sleep(100);

    assert.deepEqual(received, []);
    const fresh = await server.db.models.Auction.findByPk(auction.id);
    assert.deepEqual([fresh.status, fresh.currentPrice, fresh.version], ["ACTIVE", null, 1]);
    assert.equal(await server.db.models.Bid.count({ where: { auctionId: auction.id } }), 0);
  });

  it("după auction:leave clientul nu mai primește evenimentele licitației", async () => {
    const auction = await makeAuction();
    const leaving = await client(bogdan);
    const staying = await client(ana);
    await emitWithAck(leaving, "auction:join", { auctionId: auction.id });
    await emitWithAck(staying, "auction:join", { auctionId: auction.id });
    const received = collect(leaving, "bid:accepted");

    leaving.emit("auction:leave", { auctionId: auction.id });
    await sleep(100);
    const event = nextEvent(staying, "bid:accepted");
    await anaAgent.post(`/api/auctions/${auction.id}/bids`).send({ amount: 100 }).expect(201);
    assert.equal((await event).currentPrice, 100);
    await sleep(100);
    assert.deepEqual(received, []);
  });

  it("tranzițiile de stare ajung în camera licitației și în lobby; licitațiile DRAFT nu apar în lobby", async () => {
    const auction = await makeAuction({ status: "DRAFT", version: 0, startsAt: null, endsAt: null });
    const adminSocket = await client(admin);
    const lobby = await client(ana);
    await emitWithAck(adminSocket, "auction:join", { auctionId: auction.id });
    await emitWithAck(lobby, "lobby:join");
    const lobbyEvents = collect(lobby, "lobby:auction");

    const statusWait = nextEvent(adminSocket, "auction:status");
    await organizer.put(`/api/auctions/${auction.id}/status`).send({ status: "SCHEDULED", startsAt: "2026-12-01T19:00:00.000Z" }).expect(200);
    const event = await statusWait;
    assert.deepEqual([event.status, event.seq], ["SCHEDULED", 1]);

    await organizer.put(`/api/auctions/${auction.id}/status`).send({ status: "DRAFT" }).expect(200);
    await sleep(100);
    assert.deepEqual(lobbyEvents.map((e) => e.status), ["SCHEDULED"]);
  });

  it("readCookie găsește tokenul printre alte cookie-uri", () => {
    assert.equal(readCookie("a=1; token=abc%3D; b=2", "token"), "abc=");
    assert.equal(readCookie(undefined, "token"), null);
    assert.equal(readCookie("tokenx=1", "token"), null);
  });
});
