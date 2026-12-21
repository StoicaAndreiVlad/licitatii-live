# Plan de lucru al echipei — mafia team

> Cine ce face, în ce fișiere și cu ce commit-uri. Fiecare lucrează pe ramura proprie și intră în `main` prin
> Pull Request revizuit de un coleg. Sarcinile sunt alese astfel încât fiecare să modifice alte fișiere decât ceilalți.

## 1. Pregătire (o singură dată, fiecare membru)

```powershell
git clone https://github.com/StoicaAndreiVlad/licitatii-live.git
cd licitatii-live
git config user.name "Nume Prenume"
git config user.email "emailul-contului-de-github"
npm install
Copy-Item .env.example .env
npm run seed
npm test
```

Dacă `git` nu este recunoscut în terminal: instalați [Git](https://git-scm.com/), apoi închideți și redeschideți terminalul.

## 2. Fluxul pentru fiecare sarcină

```powershell
git checkout main
git pull
git checkout -b feat/nume-sarcina      # ex. feat/bid-rules
# ... lucru, teste (npm test) ...
git add <fișierele modificate>
git commit -m "feat(domain): regula de validare a ofertelor"
git push -u origin feat/nume-sarcina
```

Apoi pe GitHub: **Compare & pull request** → reviewer = colegul indicat mai jos → după aprobare, **Merge**.

Revizuiri încrucișate: **Andrei → Erik**, **Erik → Tudor**, **Tudor → Andrei**.

## 3. Sarcini rămase pentru M1

### Stoian Erik — pachetul CON (concurență)

| # | Sarcina | Fișiere | Commit sugerat |
|---|---|---|---|
| 1 | Revizuiește și corectează analiza pachetului CON și ADR-0002 | `docs/packages/con-concurenta.md`, `docs/adr/0002-con-consistenta-ofertelor.md` | `docs(con): revizuire analiză CON și ADR-0002` |
| 2 | Funcția pură `evaluateBid(auction, { bidderId, amount, role }, now)` → `{ ok: true, minNextBid }` sau `{ ok: false, code, details }` (regulile R1–R6 din [requirements.md](docs/requirements.md#5-reguli-de-business)) | `server/src/domain/bid-rules.js` | `feat(domain): regula de validare a ofertelor` |
| 3 | Teste unitare U-BID-1..7 și U-VAL-1 din [testing.md](docs/testing.md#21-unitate--reguli-de-business) | `server/tests/unit/bid-rules.test.js` | `test(domain): teste unitare pentru evaluateBid` |
| 4 | Cazul tehnic AI propriu | `docs/ai-usage.md` (Caz 2) | `docs(ai): caz tehnic Erik` |

### Stilpeanu Tudor — pachetul RTM (timp real)

| # | Sarcina | Fișiere | Commit sugerat |
|---|---|---|---|
| 1 | Revizuiește și corectează analiza pachetului RTM și ADR-0001 | `docs/packages/rtm-timp-real.md`, `docs/adr/0001-rtm-transport-si-reconciliere.md` | `docs(rtm): revizuire analiză RTM și ADR-0001` |
| 2 | Configurează Vitest în client: `npm i -D vitest -w client`, script `"test": "vitest run"` | `client/package.json`, `package-lock.json` | `chore(client): configurare Vitest` |
| 3 | Reducerul `applyAuctionEvent(state, event)`: aplică doar `seq = lastSeq + 1`, ignoră duplicate/vechi, la gol setează `needsResync: true` | `client/src/auction/auction-reducer.js` | `feat(client): reconcilierea stării după seq` |
| 4 | Teste U-RTM-1..4: în ordine, inversate (5, 7, 6), duplicate, instantaneu vechi | `client/src/auction/auction-reducer.test.js` | `test(client): evenimente în ordine diferită și duplicate` |
| 5 | Cazul tehnic AI propriu | `docs/ai-usage.md` (Caz 3) | `docs(ai): caz tehnic Tudor` |

### Stoica Andrei-Vlad — roluri, stări, catalog

| # | Sarcina | Fișiere | Commit sugerat |
|---|---|---|---|
| 1 | Funcția pură `canTransition(from, to, actor, { hasAcceptedBids })` → `{ ok, code? }` ([mașina de stări](docs/requirements.md#7-mașina-de-stări-a-licitației)) | `server/src/domain/auction-states.js` | `feat(domain): mașina de stări a licitației` |
| 2 | Teste U-STA-1..3: tabelul complet de tranziții, anulare cu oferte, tranziție repetată | `server/tests/unit/auction-states.test.js` | `test(domain): tranziții valide și invalide` |
| 3 | Cazul tehnic AI propriu | `docs/ai-usage.md` (Caz 1) | `docs(ai): caz tehnic Andrei` |
| 4 | Trimite titularului întrebările deschise din [requirements.md §9](docs/requirements.md#9-ipoteze-și-întrebări-deschise-pentru-titular) | – | – |

> `docs/ai-usage.md` este modificat de toți trei: completați cazurile la final, după ce celelalte PR-uri au intrat în
> `main`, ca să evitați conflictele.

## 4. Împărțirea pentru M2

| Membru | Responsabilitate | Teste |
|---|---|---|
| **Stoica Andrei-Vlad** | autentificare JWT + roluri, validarea cererilor, obiecte (CRUD), catalogul de licitații (filtrare/ordonare/paginare), crearea/editarea și tranzițiile de stare, documentația și raportul de coverage | I-AUTH, I-PERM, I-ITEM, I-LIST, I-AUC, tranziții |
| **Stoian Erik** | coada de tranzacții de scriere (`SQLITE_BUSY`), serviciul tranzacțional de ofertare (`POST /api/auctions/:id/bids`) și istoricul, varianta nesigură pentru demonstrație, „ofertele mele” și „câștigate”, `load/verify-invariants.js` | CON-1..6, I-BID, ofertele mele |
| **Stilpeanu Tudor** | integrarea cu cursul valutar, planificatorul și desemnarea câștigătorului, gateway-ul Socket.IO (camere, autentificare), testul cu 20 de clienți | RTM-1..7, I-END, I-RATES, U-WIN |

Funcțiile pure din M1 (`evaluateBid`, `canTransition`, `applyAuctionEvent`) sunt baza pe care fiecare își construiește
partea în M2. Față de planul inițial, planificatorul a trecut la Tudor (el emite evenimentele live de stare), iar
conectarea paginilor React la reducer rămâne pentru M3, împreună cu interfața.

Ordinea în care intră commit-urile în `main` (fiecare commit trece `npm test`):

| # | Membru | Commit |
|---|---|---|
| 1 | Andrei | `feat(auth): autentificare JWT în cookie httpOnly și roluri` |
| 2 | Andrei | `feat(items): administrarea obiectelor (CRUD) cu filtrare și paginare` |
| 3 | Andrei | `feat(auctions): catalog de licitații cu filtrare, ordonare și paginare; creare și editare` |
| 4 | Andrei | `feat(auctions): tranzițiile de stare ale licitației (PUT /status)` |
| 5 | Erik | `fix(db): coadă pentru tranzacțiile de scriere (SQLITE_BUSY la tranzacții simultane)` |
| 6 | Erik | `feat(bids): serviciul tranzacțional de ofertare și istoricul ofertelor` |
| 7 | Erik | `test(con): scenariile CON-1..CON-6 și varianta nesigură pentru demonstrație` |
| 8 | Erik | `feat(me): ofertele mele, licitațiile câștigate și scriptul verify-invariants` |
| 9 | Erik | `docs(con): rezultatele M2 ale pachetului CON și ADR-0002 acceptat` |
| 10 | Erik | `fix(test): redenumire con.test.js (CON e nume rezervat pe Windows)` |
| 11 | Tudor | `feat(rates): integrarea cu cursul valutar (Frankfurter + simulator local)` |
| 12 | Tudor | `feat(scheduler): planificatorul licitațiilor și desemnarea câștigătorului` |
| 13 | Tudor | `feat(realtime): gateway Socket.IO pentru licitațiile live` |
| 14 | Tudor | `test(rtm): 20 de clienți live, 100 de oferte, reconectare și evenimente în altă ordine` |
| 15 | Tudor | `docs(rtm): rezultatele M2 ale pachetului RTM, ADR-0001 acceptat, planificator și curs valutar` |
| 16 | Andrei | `docs(m2): README, raport de coverage cu praguri, arhitectura și planul actualizate` |

## 5. Reguli

- Fiecare își scrie singur codul și testele și le poate explica la susținere; un agent AI poate fi folosit, dar diff-ul se inspectează și testele se rulează de autor (vezi [ai-usage.md](docs/ai-usage.md)).
- Commit-uri mici, cu mesaje clare; fiecare commit apare pe numele celui care a făcut munca.
- Nu se adaugă în Git `.env`, baze de date sau `node_modules`.
- `main` trebuie să treacă mereu `npm test`.
