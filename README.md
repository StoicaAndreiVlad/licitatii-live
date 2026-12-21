# Licitații în timp real

Aplicație web full-stack pentru **licitații fictive** cu oferte concurente, termen-limită decis de server și
actualizări live — proiect la disciplina **Tehnologii Web**.

- **Echipa:** mafia team — Stoica Andrei-Vlad, Stoian Erik, Stilpeanu Tudor
- **Pachete arhitecturale obligatorii:** **RTM** (colaborare în timp real) + **CON** (concurență și consistență)
- **Etapa curentă:** M2 — Backend și teste (API, persistență, reguli critice, pachetele RTM și CON verificate)

## Tehnologii

Node.js LTS · Express 5 · Sequelize 6 + SQLite · Socket.IO 4 · JWT în cookie `httpOnly` (`jsonwebtoken`, `bcryptjs`) ·
`helmet` · React + Vite · `node:test` + `supertest` + `socket.io-client` + `c8` · Playwright (M3) · Artillery (M3).
Doar JavaScript cu module ECMAScript.

## Cerințe preliminare

- [Node.js LTS](https://nodejs.org/) ≥ 22.12 (testat cu Node 26)
- [Git](https://git-scm.com/)

## Instalare și rulare (dezvoltare)

```bash
npm install                 # instalează server + client (workspaces, un singur package-lock.json)
cp .env.example .env        # Windows PowerShell: Copy-Item .env.example .env
npm run seed                # creează server/data/licitatii.sqlite cu date sintetice + verifică invariantele
npm run dev:server          # API pe http://localhost:3000   (terminal 1)
npm run dev:client          # SPA pe http://localhost:5173    (terminal 2)
```

> npm ≥ 11 rulează scripturile de instalare doar pentru pachetele aprobate; `sqlite3` și `esbuild` sunt deja aprobate
> în `package.json` (`allowScripts`). Dacă apare eroarea „Could not locate the bindings file” pentru `sqlite3`, rulați
> `npm install-scripts approve sqlite3 esbuild`.

### Conturi sintetice (create de seed)

| Rol | E-mail | Parolă |
|---|---|---|
| Organizator | `organizator@licitatii.test` | valoarea `SEED_ADMIN_PASSWORD` din `.env` |
| Licitatori | `licitator01@licitatii.test` … `licitator50@licitatii.test` | valoarea `SEED_BIDDER_PASSWORD` din `.env` |

## Scripturi

| Comandă | Efect |
|---|---|
| `npm test` | toate testele backend (`node --test`, ≈ 30 s: testul care reproduce `SQLITE_BUSY` durează ≈ 20 s) |
| `npm test -w client` | testele client (Vitest) |
| `npm run coverage` | teste + raport coverage statement/branch în `server/coverage/` (text, HTML, JSON); eșuează sub 70 % / 60 % |
| `npm run seed` | recreează baza de date cu seed determinist și verifică invariantele I1–I7 |
| `npm run verify` | verifică invariantele I1–I7 în baza din `.env` (cod de ieșire 1 la încălcări) |
| `npm run build` | construiește SPA-ul în `client/dist` |
| `npm start` | pornește serverul; cu `NODE_ENV=production` servește și SPA-ul construit (aceeași origine) |
| `npm run load:l1` / `l2` / `l3` | test de încărcare — **M3** |
| `npm run test:e2e` | Playwright — **M3** |

Mod producție local:

```bash
npm run build
NODE_ENV=production npm start      # PowerShell: $env:NODE_ENV="production"; npm start
```

## Structura

```
server/   API Express, modele Sequelize, seed, teste
client/   SPA React + Vite
docs/     documentația proiectului
```

## Documentație

| Document | Conținut |
|---|---|
| [docs/requirements.md](docs/requirements.md) | actori, roluri și permisiuni, cazuri de utilizare, fluxuri cu criterii de acceptare, reguli, invariante, mașina de stări |
| [docs/architecture.md](docs/architecture.md) | arhitectură, schema de date și constrângeri, contractul API, protocolul live, securitate, integrare externă |
| [docs/packages/rtm-timp-real.md](docs/packages/rtm-timp-real.md) · [docs/packages/con-concurenta.md](docs/packages/con-concurenta.md) | pachetele arhitecturale: interpretare, alternative, verificări planificate |
| [docs/adr/](docs/adr/) | decizii arhitecturale (ADR-0001 RTM, ADR-0002 CON) |
| [docs/testing.md](docs/testing.md) | plan de testare, coverage, trasabilitate |
| [docs/capacity.md](docs/capacity.md) | profil de sarcină, obiective, niveluri de încărcare |
| [docs/ai-usage.md](docs/ai-usage.md) | instrumente AI, reguli de lucru, cazuri tehnice per student |

## Stare M2

| Cerință M2 | Unde |
|---|---|
| API și persistență funcționale | `server/src/routes/` — auth, obiecte, licitații (catalog, tranziții), oferte, ofertele mele, curs valutar; contractul în [architecture.md §5](docs/architecture.md#5-contractul-api-rest) |
| Securitate de bază | parole bcrypt, JWT în cookie `httpOnly` + `SameSite=Strict`, roluri verificate pe server la fiecare rută, validare pe server, `helmet`, limitare la login, corpuri doar JSON — [architecture.md §8](docs/architecture.md#8-securitate) |
| Reguli esențiale | R1–R12 și invariantele I1–I7 în backend și în DB: tranzacție `IMMEDIATE` + `UPDATE` condiționat + indexuri unice (`server/src/bid-service.js`), mașina de stări (`server/src/auction-status.js`), planificatorul (`server/src/scheduler.js`) |
| Teste de unitate și integrare | 230 de teste backend (`npm test`) + 4 teste client — lista în [testing.md §6](docs/testing.md#6-rezultate-m2) |
| Raport inițial de coverage | `npm run coverage` → 98 % statements, 96 % branches (prag 70 % / 60 %) — [testing.md §6](docs/testing.md#6-rezultate-m2) |
| Primul scenariu arhitectural verificabil | ambele pachete: CON-1..CON-6 ([packages/con-concurenta.md](docs/packages/con-concurenta.md)) și RTM-1..RTM-7 ([packages/rtm-timp-real.md](docs/packages/rtm-timp-real.md)) |
| Integrare externă | curs valutar Frankfurter, cu simulator local implicit (`RATES_PROVIDER`) — [architecture.md §9](docs/architecture.md#9-integrarea-externă--curs-valutar) |

### Demonstrație rapidă (API)

```bash
npm run seed && npm run dev:server
# alt terminal, în bash / Git Bash:
curl -c cookies.txt -H "Content-Type: application/json" \
     -d '{"email":"licitator01@licitatii.test","password":"Licitator#2026"}' http://localhost:3000/api/auth/login
curl -b cookies.txt "http://localhost:3000/api/auctions?status=ACTIVE&sort=endsAt&limit=5"   # notați un id și minNextBid
curl -b cookies.txt -H "Content-Type: application/json" -d '{"amount":100}' http://localhost:3000/api/auctions/1/bids
# → 409 BID_TOO_LOW cu minAmount; aceeași cerere cu suma minNextBid → 201, iar clienții conectați primesc bid:accepted
npm run verify
```

Dacă login-ul cu parola de mai sus eșuează, refaceți `.env` din `.env.example` (parolele trebuie să fie între ghilimele,
altfel `#` începe un comentariu) și rulați din nou `npm run seed`.

## Stare M1

| Cerință M1 | Unde |
|---|---|
| Repozitoriu și echipă | acest README |
| Cerințe, roluri, cazuri de utilizare, fluxuri | [requirements.md §2–4](docs/requirements.md) |
| Reguli și invariante | [requirements.md §5–6](docs/requirements.md#5-reguli-de-business) |
| Flux cu stări și tranziții | [requirements.md §7](docs/requirements.md#7-mașina-de-stări-a-licitației) |
| Schemă de date | [architecture.md §4](docs/architecture.md#4-modelul-de-date) + `server/src/models/index.js` |
| API | [architecture.md §5–6](docs/architecture.md#5-contractul-api-rest) |
| Schiță de arhitectură | [architecture.md §1](docs/architecture.md#1-vedere-de-ansamblu) |
| Alternative pentru cele două pachete | [packages/](docs/packages/), [adr/](docs/adr/) |
| Model / profil de sarcină | [capacity.md](docs/capacity.md) |
| Plan de teste | [testing.md](docs/testing.md) |
| Schelet executabil | `npm install && npm run seed && npm test && npm run dev:server` — 139 teste backend (API, constrângeri DB, seed, invariante, reguli de ofertare, mașina de stări) + 4 teste client (`npm test -w client`) |

## Echipa și împărțirea muncii

Sarcinile detaliate, cu fișiere și commit-uri, sunt în [PLAN-ECHIPA.md](PLAN-ECHIPA.md).

| Membru | Responsabilitate principală | Teste proprii |
|---|---|---|
| Stoica Andrei-Vlad | autentificare și roluri, obiecte, catalogul de licitații (filtrare/ordonare/paginare), mașina de stări și tranzițiile, securitate de bază, documentația de ansamblu | permisiuni, validare, tranziții, listări |
| Stoian Erik | **CON**: coada de tranzacții, serviciul tranzacțional de ofertare, istoricul, „ofertele mele”, `verify-invariants`, (M3) test de încărcare și capacitate | CON-1..6, oferte, unitare pentru reguli |
| Stilpeanu Tudor | **RTM**: gateway Socket.IO, reconcilierea după `seq` în client, planificatorul și câștigătorul, integrarea cu cursul valutar, (M3) paginile React și E2E | RTM-1..7, reducer, planificator, curs valutar |

Fiecare membru își scrie testele, documentează un caz tehnic AI în [docs/ai-usage.md](docs/ai-usage.md) și își poate
explica fluxurile.

### Reguli Git

- `main` este mereu executabil; lucrul se face pe ramuri `feat/...`, `fix/...`, `docs/...` și intră prin pull request revizuit de un coleg.
- Commit-uri mici, cu mesaje clare („feat(bids): tranzacție IMMEDIATE pentru plasarea ofertei”).
- `.env` și bazele de date nu se adaugă niciodată în Git (vezi `.gitignore`).
