# ADR-0002 — Consistența ofertelor concurente (CON)

- **Stare:** Acceptat (M2) — confirmat de testele CON-1..CON-6 (`server/tests/con-concurenta.test.js`)
- **Pachet:** CON
- **Data:** 2026-11-22
- **Revizuit:** Stoian Erik, 2026-11-22 — precizări la ordinea regulilor, ceasul ofertei și limitele indexului unic
- **Revizuit:** Stoian Erik, M2 — coada de tranzacții de scriere (problema `SQLITE_BUSY`) și rezultatele experimentelor

## Problemă

Mai mulți licitatori trimit simultan oferte pentru aceeași licitație, inclusiv la același preț. Fără control, două oferte
pot fi acceptate la aceeași sumă, liderul poate fi suprascris de o ofertă respinsă, iar rezultatul final devine
nedeterminist (încălcarea I1, I3–I6). Integritatea trebuie protejată pe server și în baza de date (SQLite).

## Alternative

1. Fără control (citește-verifică-scrie) — doar ca dovadă a problemei
2. Tranzacție SQLite `BEGIN IMMEDIATE`
3. `UPDATE` condiționat (compare-and-set pe `version`, `status`, `endsAt`)
4. Blocare optimistă cu reîncercări
5. Mutex / coadă în memorie per licitație
6. Doar constrângeri unice în DB

Comparația detaliată: [packages/con-concurenta.md](../packages/con-concurenta.md).

## Decizie

Combinație în straturi: **autorizare și validare înainte de tranzacție → coadă de tranzacții de scriere în proces →
tranzacție `IMMEDIATE` → evaluare cu funcția pură `evaluateBid` → `UPDATE` condiționat → indexuri unice parțiale
`(auctionId, amount)` și `(auctionId, seq)` pentru ofertele acceptate → emitere eveniment după commit.**

- **Coada de tranzacții (adăugată în M2).** Sequelize deschide pentru fiecare tranzacție SQLite o conexiune nouă.
  Două tranzacții `IMMEDIATE` simultane se ciocnesc la lock-ul de scriere, iar a doua primește `SQLITE_BUSY` (măsurat:
  14 din 20 de tranzacții simultane eșuate; testul `write-transaction.test.js` reproduce problema). `PRAGMA busy_timeout`
  nu rezolvă problema în Node: așteptarea blochează firele din pool-ul `libuv` (4 implicit), iar tranzacția care deține
  lock-ul nu mai primește un fir ca să facă `COMMIT`. Soluția aleasă: `db.writeTransaction(work)` pune tranzacțiile de
  scriere într-o coadă (un lanț de `Promise`), una după alta, în ordinea sosirii. Coada **nu înlocuiește** garanțiile din
  baza de date (alternativa 5 singură a fost respinsă): `IMMEDIATE`, `UPDATE`-ul condiționat și indexurile unice rămân
  și ar proteja datele și fără coadă — coada doar evită erorile `500`.
- Regulile R1–R6 sunt într-o singură funcție pură, `evaluateBid(auction, { bidderId, amount, role }, now)`
  (`server/src/domain/bid-rules.js`), testată izolat (U-BID-1..7, U-VAL-1). Serviciul o apelează **în** tranzacție, pe
  licitația citită în aceeași tranzacție, cu `now = clock.now()` citit după obținerea lock-ului.
- Ofertele respinse cu `409` se inserează în aceeași tranzacție, cu `rejectReason` = codul, fără a modifica licitația
  (R12, I3). Cererile `400`/`403` nu intră în tranzacție și nu apar în istoric.
- `Bid.createdAt` = același `now` folosit la evaluare, ca I2 să fie verificabilă cu ceasul injectat.
- Nu se reîncearcă automat: o ofertă care a pierdut cursa la același preț nu mai este validă.
- `UniqueConstraintError` (ultima barieră) se mapează pe `409 BID_TOO_LOW`; în acest caz rar tranzacția este anulată,
  deci oferta nu apare în istoric.

Motive: corectitudine garantată de baza de date (nu de procesul Node), comportament determinist, cod apropiat de cel din
seminarul 7, portabilitate a `UPDATE`-ului condiționat către alte SGBD-uri.

## Experiment / test (rezultate M2)

Toate scenariile rulează cu `npm test` (fișierul `server/tests/con-concurenta.test.js`), pe o bază SQLite temporară.

| Test | Rezultat M2 |
|---|---|
| U-BID-1..7, U-VAL-1 | regulile pure, inclusiv limita exactă `now = endsAt` — trec (M1) |
| CON-1 | 20 oferte simultane la 1050 → 1×`201`, 19×`409 BID_TOO_LOW`, zero `5xx`; DB: 1 `ACCEPTED`, 19 `REJECTED` cu motiv, `version` +1 — **trece** |
| CON-2 | CON-1 repetat de 30 de ori (600 de cereri) — **30/30** |
| CON-3 | 100 oferte (20 × 5, seed fix) → sume strict crescătoare după `seq`, nr. `201` = nr. `ACCEPTED` noi, I1–I7 respectate — **trece** |
| CON-4 | ceas injectat care trece de `endsAt` în timpul rafalei → nicio ofertă acceptată după `endsAt`, restul `409 AUCTION_CLOSED`, liderul = oferta maximă — **trece**; închiderea de către planificator este verificată în testul planificatorului |
| CON-5 | varianta nesigură (`unsafe-place-bid.js`) → toate cele 20 de cereri trec de verificare, liderul din licitație nu mai corespunde ofertei acceptate (I5 încălcată) — **defect reprodus** |
| CON-6 | eroare injectată între `UPDATE` și `INSERT` → rollback complet (preț, lider, `version` neschimbate, nicio ofertă nouă) — **trece** |
| I4 | o ofertă acceptată la aceeași sumă oprită de indexul unic → `409`, nu `500` — **trece** |

- Măsurare (M3): latența p95 a `POST bid` la trei niveluri de încărcare, pentru a cuantifica costul serializării.

## Consecințe și limite

- (+) Integritatea nu depinde de interfață sau de un singur proces.
- (+) Istoricul conține și ofertele respinse (util pentru verificare și demonstrație).
- (−) SQLite serializează toate scrierile: debitul total de oferte este plafonat; se măsoară în [capacity.md](../capacity.md).
- (−) Coada este în memoria procesului: funcționează pentru un singur proces Node (ipoteza proiectului). Cu mai multe
  procese, corectitudinea rămâne (o asigură baza de date), dar ar reapărea erorile `SQLITE_BUSY` sub sarcină.
- (−) Scrierea ofertelor respinse crește volumul de scrieri sub sarcină; dacă devine blocaj, se poate renunța la persistarea lor (decizie documentată).
- (−) `IMMEDIATE` este specific SQLite; pe PostgreSQL s-ar folosi `SELECT … FOR UPDATE` sau doar `UPDATE`-ul condiționat.
- (−) O cerere care așteaptă lock-ul peste `endsAt` este respinsă cu `AUCTION_CLOSED`, deși a ajuns la server înainte de
  termen; regula este „momentul evaluării pe server”, iar CON-4 măsoară cât de des se întâmplă.
- (+) Regulile sunt separate de persistență: aceeași funcție poate fi folosită și de varianta nesigură (CON-5), ca
  diferența dintre variante să fie doar controlul concurenței, nu regulile.
