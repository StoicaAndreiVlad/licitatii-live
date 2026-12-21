# Plan de testare

> Etapa **M2**: strategia, instrumentele, cazurile planificate și trasabilitatea din M1 (§1–§5), plus rezultatele M2
> (§6): testele implementate, raportul inițial de coverage și lacunele cunoscute. Raportul final se adaugă în M3.

## 1. Niveluri și instrumente

| Nivel | Ce acoperă | Instrument | Locație |
|---|---|---|---|
| Unitate | reguli pure: `evaluateBid`, tranziții de stare, desemnarea câștigătorului, validări, reducerul client `applyAuctionEvent` | `node:test` (server), Vitest (client) | `server/tests/unit`, `client/src/**/*.test.js` |
| Integrare API + persistență | rute REST reale pe SQLite temporar: autentificare, CRUD, tranziții, oferte, filtrare/paginare, curs valutar cu simulator | `node:test` + `supertest` | `server/tests/*.test.js` (un fișier pe resursă) |
| Negative | validare (400), neautentificat (401), rol greșit (403), obiect străin / `DRAFT` (404), conflicte (409) | idem | în același fișier cu cazurile pozitive ale resursei |
| CON | cereri concurente reale + verificarea DB | `node:test` + `Promise.all` cu `supertest` | `server/tests/con-concurenta.test.js`, `write-transaction.test.js` |
| RTM | 20 clienți Socket.IO, reconectare, ordine diferită, autorizare mesaje | `node:test` + `socket.io-client` | `server/tests/realtime.test.js`, `rtm.test.js` |
| Componente UI | stări de încărcare/eroare/gol, formular de ofertă | Vitest + Testing Library | `client/src` |
| End-to-end | flux complet organizator + 2 licitatori | Playwright | `e2e/` |
| Încărcare | L1/L2/L3 | Artillery + scripturi Node | `load/` (vezi [capacity.md](capacity.md)) |

Principii: fiecare test își creează propria bază SQLite temporară (fișier în `os.tmpdir()`), deci testele sunt
independente; ceasul este injectat (`clock`) pentru teste de termen-limită fără `sleep`; seed-ul este determinist.

## 2. Cazuri planificate

### 2.1 Unitate — reguli de business

| ID | Caz | Așteptat |
|---|---|---|
| U-BID-1 | prima ofertă = `startPrice` | acceptată |
| U-BID-2 | prima ofertă = `startPrice − 1` | `BID_TOO_LOW` |
| U-BID-3 | ofertă = `currentPrice + minIncrement` (limită exactă) | acceptată |
| U-BID-4 | ofertă = `currentPrice + minIncrement − 1` | `BID_TOO_LOW`, `minAmount` corect |
| U-BID-5 | `now = endsAt − 1 ms` / `now = endsAt` / `now > endsAt` | acceptată / `AUCTION_CLOSED` / `AUCTION_CLOSED` |
| U-BID-6 | licitație `SCHEDULED` / `ENDED` / `CANCELLED` | `AUCTION_NOT_ACTIVE` / `AUCTION_CLOSED` / `AUCTION_NOT_ACTIVE` |
| U-BID-7 | liderul licitează din nou | `ALREADY_LEADING` |
| U-STA-1 | tabel complet de tranziții (5 × 5 stări × 2 roluri + sistem) | doar tranzițiile din [requirements.md §7](requirements.md#7-mașina-de-stări-a-licitației) permise |
| U-STA-2 | `ACTIVE → CANCELLED` cu oferte | `AUCTION_HAS_BIDS` |
| U-STA-3 | tranziție către starea curentă | „fără efect” (idempotent) |
| U-WIN-1 | fără oferte | `UNSOLD`, fără câștigător |
| U-WIN-2 | mai multe oferte acceptate | câștigătorul = suma maximă |
| U-RTM-1 | reducer: `seq` 5, 6, 7 în ordine | stare = 7 |
| U-RTM-2 | reducer: 5, 7, 6 | la 7 → gol detectat (`needsResync`), starea nu regresează |
| U-RTM-3 | reducer: duplicat 6, 6 | al doilea ignorat |
| U-RTM-4 | reducer: instantaneu cu `version` mai mic decât `lastSeq` | ignorat |
| U-VAL-1 | `amount`: `"100"`, `10.5`, `-1`, `0`, lipsă, `1e12`, `null` | `VALIDATION_ERROR` |

### 2.2 Integrare și negative — API

| ID | Caz | Așteptat |
|---|---|---|
| I-AUTH-1 | register → login → me | 201 → 200 + cookie `httpOnly` → 200 fără `passwordHash` |
| I-AUTH-2 | login cu parolă greșită / e-mail inexistent | 401 `INVALID_CREDENTIALS` (același mesaj) |
| I-AUTH-3 | register cu e-mail existent | 409 `EMAIL_TAKEN` |
| I-AUTH-4 | register nu poate crea `admin` (câmp `role` în body) | câmp respins (400) sau ignorat — rolul rămâne `bidder` |
| I-AUTH-5 | parola este stocată hash-uit | coloana `passwordHash` ≠ parola, începe cu `$2` |
| I-PERM-1 | licitator → `POST /api/items`, `POST /api/auctions`, `PUT …/status` | 403, DB neschimbată |
| I-PERM-2 | organizator → `POST …/bids` | 403 |
| I-PERM-3 | fără cookie → orice rută protejată | 401 |
| I-PERM-4 | licitator → `GET /api/auctions/:id` pentru `DRAFT`; `GET /api/auctions?status=DRAFT` | 404; listă fără `DRAFT` |
| I-ITEM-1 | CRUD obiect; ștergere obiect cu licitații | 201/200/204; 409 `ITEM_IN_USE` |
| I-AUC-1 | a doua licitație deschisă pentru același obiect | 409 `ITEM_HAS_OPEN_AUCTION` (și direct în DB: `UniqueConstraintError`) |
| I-AUC-2 | `PUT status` repetat | aceeași stare, `version` neschimbat la repetare |
| I-AUC-3 | `PATCH` pe licitație non-`DRAFT` | 409 `AUCTION_NOT_EDITABLE` |
| I-BID-1 | ofertă validă | 201; DB: `ACCEPTED`, `seq`; licitația actualizată |
| I-BID-2 | ofertă respinsă | 409; DB: `REJECTED` cu motiv; licitația neschimbată (I3) |
| I-BID-3 | ofertă după `endsAt` (ceas injectat) | 409 `AUCTION_CLOSED` |
| I-BID-4 | eroare injectată în tranzacție | 500; rollback complet (CON-6) |
| I-LIST-1 | filtrare după `status`, `category`, `q`, `minPrice`/`maxPrice` | doar elementele corespunzătoare |
| I-LIST-2 | ordonare `-currentPrice`, `endsAt` | ordine corectă, stabilă (cheie secundară `id`) |
| I-LIST-3 | paginare peste tot setul | uniunea paginilor = setul complet, fără duplicate; `meta.total` corect |
| I-LIST-4 | `limit=0`, `limit=500`, `sort=passwordHash`, `page=-1` | 400 |
| I-END-1 | planificator închide licitația | `ENDED`, `outcome`, câștigător corect; evenimentul `auction:status` emis |
| I-RATES-1 | simulator OK / timeout / 500 / răspuns invalid | 200 / 200 `stale:true` (cu cache) sau 503 |
| I-SEC-1 | răspunsurile nu conțin `passwordHash` / e-mailul altor utilizatori | verificare pe toate rutele de listare |

### 2.3 Pachete

Cazurile CON-1..CON-6 sunt descrise în [packages/con-concurenta.md](packages/con-concurenta.md#5-verificări-obligatorii-planificate),
iar RTM-1..RTM-7 în [packages/rtm-timp-real.md](packages/rtm-timp-real.md#5-verificări-obligatorii-planificate).

### 2.4 End-to-end (Playwright)

**E2E-1 — „licitație completă”**: organizatorul se autentifică, creează un obiect și o licitație de 20 s, o pornește;
licitatorii A și B (contexte separate) o deschid; A licitează → B vede noul preț fără refresh; B supralicitează → A vede;
A încearcă o sumă prea mică → mesaj de eroare; la expirare ambii văd „Câștigător: B”; B vede licitația în „Câștigate”.

## 3. Coverage

- Instrument: `c8` peste `node --test` (raport `text`, `html`, `json-summary`) — `npm run coverage` în `server/`.
- Praguri de proiect: **≥ 70 % statements**, **≥ 60 % branches** pentru codul backend scris de echipă — impuse din M2:
  `npm run coverage` eșuează (cod de ieșire ≠ 0) sub aceste valori (`c8 --check-coverage`).
- **Excluderi (justificate):**
  - `src/seed.js` — generator de date, nu logică de producție;
  - `src/server.js` — bootstrap (ascultare port, semnale); logica testabilă este în `app.js`;
  - `src/config.js` — configurare (citește `.env` și pune valori implicite);
  - `node_modules/`, `client/` (raport separat), fișierele de configurare și eventualele migrări (proiectul nu are migrări:
    schema este creată de `sequelize.sync()` din modele).
- Raportul inițial de lacune este în [§6.3](#63-lacune-și-riscuri-raport-inițial); raportul final se face în M3.

## 4. Trasabilitate cerințe → teste

| Cerință / invariantă | Teste |
|---|---|
| F1 (AC1.1–AC1.6) | I-ITEM-1, I-AUC-1..3, I-PERM-1, U-STA-1..3, E2E-1 |
| F2 (AC2.1–AC2.6) | U-BID-1..7, U-VAL-1, I-BID-1..3, I-PERM-2, RTM-1, E2E-1 |
| F3 (AC3.1–AC3.4) | U-WIN-1..2, I-END-1, CON-4, E2E-1 |
| F4 (AC4.1–AC4.3) | U-RTM-1..4, RTM-2, RTM-3 |
| F5 (AC5.1–AC5.4) | I-LIST-1..4, I-PERM-4 |
| I1, I2 | U-BID-*, I-BID-3, CON-1, CON-3, CON-4 |
| I3 | I-BID-2, RTM-7, CON-1 |
| I4, I5 | CON-1, CON-2, CON-3, `verify-invariants` |
| I6 | U-WIN-*, I-END-1, CON-4 |
| I7 | I-AUC-1 |
| Securitate de bază | I-AUTH-*, I-PERM-*, I-SEC-1, RTM-4..6 |

## 5. Rulare

```bash
npm test                              # toate testele backend (≈ 30 s)
npm test -w client                    # testele client (Vitest)
npm run coverage                      # backend + raport coverage în server/coverage/, cu pragurile de mai sus
node --test server/tests/con-concurenta.test.js  # un singur fișier (aici: pachetul CON)
```

## 6. Rezultate M2

Mediu: Node.js 22, Linux, câte o bază SQLite temporară pentru fiecare fișier de test. `npm test` → **230/230** teste
backend trec (≈ 30 s), `npm test -w client` → **4/4**.

### 6.1 Teste automate

| Fișier (`server/tests/`) | Teste | Ce verifică | Autor |
|---|---:|---|---|
| `auth.test.js` | 11 | I-AUTH-1..5, I-PERM-3, logout, corp non-JSON → 415 (CSRF), 429 la login, antete `helmet` | Andrei |
| `items.test.js` | 6 | I-ITEM-1, I-PERM-1, I-PERM-3, validare, filtrare/ordonare/paginare obiecte | Andrei |
| `auctions.test.js` | 10 | I-LIST-1..4, I-PERM-1, I-PERM-4, AC1.1–AC1.3, I-AUC-1, I-AUC-3, instantaneul fără date sensibile | Andrei |
| `auction-status.test.js` | 8 | AC1.4–AC1.6, I-AUC-2 (idempotență), R9, AC3.3, programarea, compare-and-set (`CONCURRENT_UPDATE`) | Andrei |
| `write-transaction.test.js` | 3 | `SQLITE_BUSY` reprodus fără coadă; coada `writeTransaction`; rollback fără blocarea cozii | Erik |
| `bids.test.js` | 9 | I-BID-1..4, AC2.1–AC2.5, I-PERM-2, U-VAL-1, istoricul ofertelor (`afterSeq`, filtre, ordonare) | Erik |
| `con-concurenta.test.js` | 7 | CON-1..CON-6, indexul unic I4 → 409 | Erik |
| `me.test.js` | 4 | „ofertele mele”, „licitațiile câștigate”, permisiuni, `load/verify-invariants.js` (cod 0 / 1) | Erik |
| `rates.test.js` | 12 | I-RATES-1: răspuns corect, cache 1 h, timeout / HTTP 500 / răspuns invalid cu și fără cache, `GET /api/rates` | Tudor |
| `unit/winner.test.js` | 3 | U-WIN-1..2, AC3.2 | Tudor |
| `scheduler.test.js` | 7 | I-END-1, AC3.1, AC3.4, pornirea programată, recuperarea după oprire, tick-uri simultane, CON-4 cu planificatorul | Tudor |
| `realtime.test.js` | 9 | RTM-4..RTM-7, instantaneul la `auction:join`, AC2.1 live, `auction:leave`, lobby | Tudor |
| `rtm.test.js` | 2 | RTM-1 + RTM-3 (20 clienți, 100 oferte, evenimente în altă ordine), RTM-2 (reconectare) | Tudor |
| din M1: `health`, `schema`, `seed`, `unit/auction-states`, `unit/bid-rules` | 139 | schelet API, constrângeri DB, seed + I1–I7, U-STA-1..3, U-BID-1..7 | M1 |
| **Total backend** | **230** | | |
| client: `src/auction/auction-reducer.test.js` | 4 | U-RTM-1..4 | M1 |

Toate cazurile planificate în §2.1–§2.3 sunt automatizate. Rămân pentru M3: E2E-1, testele componentelor UI și testele
de încărcare.

### 6.2 Coverage (raport inițial)

`npm run coverage` — `c8` peste `node --test`, cu `--all` (intră în raport și fișierele pe care niciun test nu le încarcă):

| Zonă | Statements | Branches | Functions |
|---|---:|---:|---:|
| **Total backend** | **98,49 %** | **95,81 %** | **98,03 %** |
| `src/` (servicii, gateway, planificator, validare, erori) | 97,71 % | 93,46 % | 96,82 % |
| `src/domain/` (reguli pure) | 100 % | 100 % | 100 % |
| `src/middleware/` (autentificare) | 100 % | 100 % | 100 % |
| `src/models/` | 100 % | 96,42 % | 100 % |
| `src/routes/` | 98,74 % | 97,95 % | 100 % |

Pragurile de proiect (70 % / 60 %) sunt depășite. Sub 95 % statements sunt doar `app.js` (92,4 %), `invariants.js`
(93,1 %) și `realtime.js` (94,1 %). Raportul complet pe fișiere și linii se generează în `server/coverage/index.html`
(nu se versionează). Un coverage mare arată că fiecare ramură a fost executată, nu că este corectă: dovezile de
corectitudine sunt aserțiunile din teste, în special verificarea bazei de date după scenariile CON și RTM.

### 6.3 Lacune și riscuri (raport inițial)

| Funcționalitate insuficient testată | De ce | Risc | Ce facem |
|---|---|---|---|
| Furnizorul real de curs valutar (Frankfurter) | testele folosesc simulatorul (determinist, fără rețea) | mediu-scăzut: dacă API-ul se schimbă, serverul servește ultima valoare (`stale: true`) sau `503`, iar prețurile rămân în RON | verificare manuală cu `RATES_PROVIDER=frankfurter` |
| Erori neprevăzute (ex. baza de date cade în timpul cererii): handshake și `auction:join` (`realtime.js` 32–34, 49–51), planificatorul (`scheduler.js` 21–22), crearea licitației (`auctions-router.js` 68–69) | greu de provocat prin API | scăzut: eroarea este jurnalizată, clientul primește `INTERNAL_ERROR` / 500, planificatorul reia la tick-ul următor | M3: test cu baza închisă forțat |
| Cursa „licitație creată între verificare și ștergerea obiectului” (`items-router.js` 128–132) | greu de reprodus prin API | scăzut: cheia externă `RESTRICT` o oprește oricum (testată în `schema.test.js`), iar ruta răspunde 409 | — |
| `checkInvariants`: ramurile I1 „oferte acceptate în altă stare” și I5 „preț fără oferte” (`invariants.js` 31–32, 48–49) | testul cu date corupte acoperă alte ramuri ale I5, I6 și I7 | scăzut: instrument de verificare, nu logică de producție | M3: completăm testul cu date corupte |
| Servirea SPA-ului construit (`app.js` 70–75) | rulează doar în mod producție, cu `client/dist` | scăzut | verificare manuală (`npm run build`, apoi `NODE_ENV=production npm start`); M3: E2E pe build |
| I-SEC-1 pe toate rutele de listare | aserțiunea „fără e-mail / `passwordHash`” există pentru login, detaliul licitației, istoricul ofertelor, instantaneu și evenimentele live; celelalte listări folosesc aceleași funcții de afișare (`auctionView`, `bidView`) | scăzut | M3: o aserțiune comună pentru toate listările |
| Interfața React și fluxul E2E | etapa M3 | — | M3 |
| Încărcare și capacitate (L1–L3) | etapa M3 | mediu: coada de scrieri serializează tranzacțiile și funcționează într-un singur proces Node | M3 — [capacity.md](capacity.md) |

Durata: `write-transaction.test.js` reproduce intenționat `SQLITE_BUSY` și durează ≈ 20 s; celelalte fișiere rulează
în câteva secunde.
