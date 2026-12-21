import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { after, before, describe, it } from "node:test";
import { applyAuctionEvent } from "../../client/src/auction/auction-reducer.js";
import { checkInvariants } from "../src/invariants.js";
import { createRng } from "../src/seed.js";
import { createUser, loginAs } from "./helpers.js";
import { connectClient, emitWithAck, startRealtimeServer, tokenFor } from "./realtime-helpers.js";

const BIDDERS = 20;

// client de test: aplică evenimentele cu reducerul real din client și, la gol, cere din nou instantaneul
function createLiveClient(socket, auctionId, { swapPairs = false } = {}) {
  const client = { state: { lastSeq: 0 }, received: [], resyncs: 0, pending: [] };
  let held = null;

  async function resync() {
    client.resyncs += 1;
    const { snapshot } = await emitWithAck(socket, "auction:join", { auctionId });
    client.state = applyAuctionEvent(client.state, snapshot);
  }

  function deliver(event) {
    client.state = applyAuctionEvent(client.state, event);
    if (client.state.needsResync) client.pending.push(resync());
  }

  client.join = async () => {
    const reply = await emitWithAck(socket, "auction:join", { auctionId });
    client.state = applyAuctionEvent(client.state, reply.snapshot);
  };

  // cu swapPairs, perechile de evenimente sunt date reducerului în ordine inversă
  socket.on("bid:accepted", (payload) => {
    const event = { type: "bid:accepted", ...payload };
    client.received.push({ seq: event.seq, at: performance.now() });
    if (!swapPairs) return deliver(event);
    if (held === null) {
      held = event;
      return;
    }
    deliver(event);
    deliver(held);
    held = null;
  });

  client.settle = async () => {
    if (held) deliver(held);
    held = null;
    await Promise.all(client.pending);
    if (client.state.needsResync) await resync();
  };
  return client;
}

const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};

describe("pachetul RTM — 20 de clienți live", () => {
  let server;
  let admin;
  const bidders = [];
  const agents = [];
  const sockets = [];

  async function activeAuction() {
    const item = await server.db.models.Item.create({ title: `Licitație live ${Math.random()}`, category: "arta", createdById: admin.id });
    return server.db.models.Auction.create({
      itemId: item.id, createdById: admin.id, startPrice: 1000, minIncrement: 50, durationSec: 3600,
      status: "ACTIVE", version: 1, startsAt: new Date("2026-12-01T17:30:00.000Z"), endsAt: new Date("2026-12-01T18:30:00.000Z"),
    });
  }

  async function dbState(auctionId) {
    const auction = await server.db.models.Auction.findByPk(auctionId);
    return { lastSeq: auction.version, currentPrice: auction.currentPrice, leaderId: auction.leaderId };
  }

  const clientState = (client) => ({
    lastSeq: client.state.lastSeq,
    currentPrice: client.state.currentPrice,
    leaderId: client.state.leader?.id ?? null,
  });

  before(async () => {
    server = await startRealtimeServer();
    admin = await createUser(server.db, { email: "organizator@test.ro", role: "admin" });
    for (let i = 1; i <= BIDDERS; i += 1) {
      const user = await createUser(server.db, { email: `licitator${i}@test.ro`, displayName: `Licitator ${i}` });
      bidders.push(user);
      agents.push(await loginAs(server.app, user.email));
      sockets.push(await connectClient(server.baseUrl, tokenFor(user)));
    }
  });

  after(async () => {
    for (const socket of sockets) socket.close();
    await server.stop();
  });

  it("RTM-1 + RTM-3: 20 clienți, 100 oferte concurente; un client primește evenimentele în altă ordine", async (t) => {
    const auction = await activeAuction();
    const clients = sockets.map((socket, index) => createLiveClient(socket, auction.id, { swapPairs: index === 0 }));
    await Promise.all(clients.map((client) => client.join()));

    const emittedAt = new Map();
    server.events.prependListener("bid:accepted", (event) => emittedAt.set(event.seq, performance.now()));

    // fiecare din cei 20 de licitatori trimite 5 oferte crescătoare, toate deodată
    const rng = createRng(13);
    const requests = [];
    agents.forEach((agent) => {
      let amount = 1000;
      for (let k = 0; k < 5; k += 1) {
        amount += 50 + 10 * Math.floor(rng() * 30);
        requests.push(agent.post(`/api/auctions/${auction.id}/bids`).send({ amount }));
      }
    });
    const responses = await Promise.all(requests);
    assert.equal(responses.length, 100);
    assert.ok(responses.every((r) => r.status === 201 || r.status === 409));
    const acceptedCount = responses.filter((r) => r.status === 201).length;

    for (let waited = 0; waited < 2000 && clients.some((c) => c.received.length < acceptedCount); waited += 20) {
      await sleep(20);
    }
    await Promise.all(clients.map((client) => client.settle()));

    // toți clienții trebuie să ajungă la aceeași stare ca baza de date
    const expected = await dbState(auction.id);
    const acceptedSeqs = (await server.db.models.Bid.findAll({ where: { auctionId: auction.id, status: "ACCEPTED" } })).map((b) => b.seq);
    for (const client of clients) {
      assert.deepEqual(client.received.map((e) => e.seq).sort((a, b) => a - b), acceptedSeqs.sort((a, b) => a - b));
      assert.deepEqual(clientState(client), expected, "starea finală a clientului = starea din DB");
    }
    assert.ok(clients[0].resyncs >= 1);
    assert.deepEqual(await checkInvariants(server.db.models), []);

    // întârzierea de la commit până când evenimentul ajunge în client
    const latencies = clients.flatMap((client) => client.received.map((e) => e.at - emittedAt.get(e.seq)));
    const p50 = percentile(latencies, 50);
    const p95 = percentile(latencies, 95);
    const max = Math.max(...latencies);
    t.diagnostic(`oferte acceptate: ${acceptedCount}/100; livrări: ${latencies.length}; ` +
      `întârziere commit → client: p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${max.toFixed(1)} ms`);
    assert.ok(p95 < 1000, `p95 = ${p95} ms`);
  });

  it("RTM-2: un client deconectat revine și ajunge la starea din DB, cu istoricul completat", async () => {
    const auction = await activeAuction();
    const socket = sockets[0];
    const client = createLiveClient(socket, auction.id);
    await client.join();
    await agents[1].post(`/api/auctions/${auction.id}/bids`).send({ amount: 1000 }).expect(201);
    for (let waited = 0; waited < 1000 && client.state.lastSeq < 2; waited += 10) await sleep(10);
    const seqBefore = client.state.lastSeq;
    assert.equal(seqBefore, 2);

    // clientul pierde conexiunea, iar între timp se acceptă 3 oferte
    socket.disconnect();
    await agents[2].post(`/api/auctions/${auction.id}/bids`).send({ amount: 1100 }).expect(201);
    await agents[3].post(`/api/auctions/${auction.id}/bids`).send({ amount: 1200 }).expect(201);
    await agents[4].post(`/api/auctions/${auction.id}/bids`).send({ amount: 1300 }).expect(201);
    assert.equal(client.state.lastSeq, seqBefore);

    // la revenire cere din nou instantaneul, apoi istoricul lipsă (afterSeq)
    await new Promise((resolve) => {
      socket.once("connect", resolve);
      socket.connect();
    });
    await client.join();
    assert.deepEqual(clientState(client), await dbState(auction.id));

    const missed = await agents[0].get(`/api/auctions/${auction.id}/bids`).query({ afterSeq: seqBefore, sort: "createdAt" }).expect(200);
    assert.deepEqual(missed.body.data.map((b) => b.amount), [1100, 1200, 1300]);
  });
});
