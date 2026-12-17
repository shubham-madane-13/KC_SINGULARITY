# Golden Hour — Ambulance Routing & Hospital Pre-Alert (Mumbai)

Prototype for **Singularity 2.0 · PS-01 · Golden-Hour Ambulance Routing & Hospital Pre-Alert**.
It answers the brief's core question — *which hospital is ready, not merely nearest* — with a working
dispatch console, hospital console, ambulance-crew view and family tracker, backed by a small Node API.

## Run it

```bash
npm install
npm start          # http://localhost:3000
npm test           # API / engine tests (node:test)
```

Docker: `docker build -t golden-hour . && docker run -p 3000:3000 golden-hour`
(`render.yaml` is included for one-click Render deploys; any Node/Docker host works. Health check: `/healthz`.)

Environment variables: `PORT` (3000), `OSRM_URL` (optional OSRM server for real road geometry; falls back to the built-in estimator), `RETENTION_MIN` (purge closed incidents, default 60), `RATE_LIMIT` (req/min/IP, default 600).

## Demo script (2 minutes)
1. **Dispatch** → set *Time* to “18:30 evening peak”, pick **Borivali East**, type **Cardiac**, click *Load sample patient*. Ranked hospitals appear with ETA, readiness checklist, data freshness, redirect risk. Bhagwati Hospital (nearest) is excluded — no cath lab.
2. Toggle **Monsoon** — ETAs rise, Kurla/Hindmata-type routes show waterlogging detours. Try **Kurla West** + trauma.
3. **Dispatch here** → set *Speed* 30×. Open **Hospital** console for the destination: minimised pre-alert, prepare-checklist, ETA updates.
4. Click **Cannot accept…** → the ambulance is auto-redirected from its current position. Timeline on Dispatch shows the delay.
5. In **Hospital** pick a no-feed hospital (e.g. St George's) and publish readiness — it onboards as a manual feed.
6. **Ambulance crew** → tick *Simulate tunnel*, press “Arrived”: queued locally, synced on reconnect.
7. **Dispatch → Copy family link** → open in **Family**: destination + ETA only.

## How it works
`expected time to definitive care = ETA + (1 − P_ready) × redirect penalty (24 min)`

* **P_ready** = product over the resources the emergency needs (specialist on duty, cath lab/CT, ICU/NICU bed, ER bay, ventilator, blood) of live-reported probability, blended with a prior by **data freshness**. Beds already **held** for inbound ambulances are subtracted.
* **No live feed** → neutral prior + “verify by phone” flag; hospitals can start reporting via the console and become a manual feed.
* **ETA** → distance × hour-of-day congestion × Mumbai corridor hot-spots (WEH, EEH, LBS, JVLR, Sion–Panvel) + monsoon waterlogging detours (Hindmata, Kurla, Milan Subway…). OSRM pluggable.
* **Pre-alert** at dispatch, updated at T-10/T-5/T-2 and on every re-route; payload is allow-listed per emergency type.
* **No capacity** → hospital declines → auto re-rank from the ambulance's current position and redirect; readiness drops en route raise a warning with a suggested alternative.
* **Privacy** (DPDP Act 2023): no names/phones/addresses, validated allow-list fields, per-hospital alert scoping, family view without clinical data, retention purge, audit log (`/api/audit`).
* **Safety**: decision support only; nothing blocks the ambulance.
* **Reliability**: crew view caches assignment and queues updates offline.
* **Scalability**: matching is capability/data driven — add a city via data files (see `docs/DATA_SCHEMA.md`).

## Real vs simulated data
| Data | Status |
|---|---|
| Hospital names, areas, approximate coordinates | Real |
| Beds, ventilators, blood, rosters, equipment, capability profiles | **Simulated** (documented schema) |
| Routing / traffic / waterlogging | **Heuristic model** (OSRM-ready) |
| Ambulance fleet & GPS | **Simulated** |

## Layout
```
server/engine/{matching,routing,traffic,state,geo}.js   core logic
server/routes.js, server/index.js                       REST API + static hosting
public/                                                 vanilla-JS SPA (Leaflet vendored)
test/api.test.js                                        engine + API tests
```
State is in-memory (single instance) — for production swap `engine/state.js` storage for Redis/Postgres and add authentication per role (dispatcher / hospital / crew).
