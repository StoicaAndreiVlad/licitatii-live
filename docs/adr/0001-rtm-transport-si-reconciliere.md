# ADR-0001 — Transport live și reconcilierea stării (RTM)

- **Stare:** Acceptat (M2) — confirmat de testele RTM-1..RTM-7 (`server/tests/realtime.test.js`, `server/tests/rtm.test.js`); M3: test de încărcare
- **Pachet:** RTM
- **Data:** 2026-11-22
- **Revizuit:** Stilpeanu Tudor, M2 — implementarea gateway-ului și rezultatele experimentelor

## Problemă

Licitatorii trebuie să vadă oferta acceptată, liderul, termenul și rezultatul fără refresh, cu întârziere mică, chiar dacă
pierd temporar conexiunea sau dacă evenimentele ajung în altă ordine. Trebuie verificată și autorizarea mesajelor.

## Alternative

1. Polling scurt / long polling
2. Server-Sent Events (SSE) + `Last-Event-ID`
3. WebSocket nativ (`ws`)
4. Socket.IO

și, pentru reconciliere: aplicare oarbă, ordonare după `seq`, reluare din jurnal de evenimente, instantaneu la reconectare.
Comparația detaliată: [packages/rtm-timp-real.md](../packages/rtm-timp-real.md).

## Decizie

**Socket.IO** pentru notificări server → client, cu camere per licitație și autentificare la handshake prin cookie-ul JWT.
Scrierile (ofertele) rămân exclusiv pe REST. **Reconcilierea**: fiecare eveniment poartă `seq = auction.version`; clientul
aplică doar `seq = lastSeq + 1`, ignoră duplicatele/evenimentele vechi și cere un instantaneu la gol sau reconectare.

Motive principale: reconectare și heartbeat gata făcute, camere, middleware de autentificare, suport în Artillery pentru
testul de încărcare, acoperit la curs. Corectitudinea nu depinde de garanțiile transportului, ci de `seq` + instantaneu.

## Experiment / test (rezultate M2)

Implementare: [`server/src/realtime.js`](../../server/src/realtime.js). Evenimentele pleacă de pe magistrala internă
`events` (Node `EventEmitter`), pe care rutele și planificatorul publică **după** commit; gateway-ul doar le trimite
camerelor. Clienții din teste folosesc reducerul real din SPA (`client/src/auction/auction-reducer.js`).

| Test | Rezultat M2 |
|---|---|
| RTM-1 | 20 de clienți în aceeași cameră, 100 de oferte concurente → fiecare client primește toate evenimentele `bid:accepted`, iar starea finală = DB. Întârzierea `commit → recepție` (aceeași mașină, 4 vCPU): p50 ≈ 2 ms, p95 ≈ 3–5 ms, max < 5 ms — mult sub ținta de 300 ms |
| RTM-2 | deconectare, 3 oferte ratate, reconectare → instantaneul aduce `version`, prețul și liderul din DB; istoricul se completează cu `GET …/bids?afterSeq=` |
| RTM-3 | unit: `5, 7, 6, 6` (M1). Integrare: un client primește perechile de evenimente inversate → detectează golul, se resincronizează și ajunge la starea din DB fără regres |
| RTM-4 | fără cookie, token expirat sau semnat cu alt secret → `connect_error` `UNAUTHENTICATED` |
| RTM-5 | licitator → `auction:join` pe `DRAFT` → `{ ok: false, error: { code: "NOT_FOUND" } }`; organizatorul poate |
| RTM-6 | `bid:accepted` / `bid:place` / `auction:status` trimise de client → ignorate, DB neschimbată, niciun broadcast |
| RTM-7 | ofertă respinsă (`409`) → niciun eveniment |

Reproducere: `node --test server/tests/realtime.test.js server/tests/rtm.test.js` (valorile de întârziere apar ca
diagnostic în ieșirea testului). Testul comun de încărcare cu Artillery (motorul Socket.IO) rămâne pentru M3.

## Consecințe și limite

- (+) Un singur cod de reconciliere pentru ordine diferită, duplicate și reconectare.
- (+) Fără tabel suplimentar de evenimente.
- (−) Dependență de protocolul Socket.IO pe client și în testele de încărcare.
- (−) Un singur proces; scalarea orizontală ar cere adaptor partajat.
- (−) Măsurarea întârzierii este validă doar cu clienți pe aceeași mașină cu serverul.
- Dacă experimentele arată probleme (ex. overhead la 20 clienți), alternativa de rezervă este SSE cu `Last-Event-ID = seq`.
