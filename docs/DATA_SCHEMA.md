# Hospital readiness feed — documented schema (simulated source)

Hospitals push (or staff manually enter) this document. `POST /api/hospitals/:id/readiness` accepts the same shape.

```json
{
  "counts": { "icu": 6, "nicu": 3, "erBays": 4, "ventilators": 5 },
  "specialists": { "cardiology": true, "neurology": true, "neurosurgery": false,
                   "traumaTeam": true, "obstetrics": true, "paediatrics": true, "burnsUnit": false },
  "equipment": { "cathLab": true, "ct": true },
  "bloodUnits": 12
}
```

* `counts.*` are **free** units, clamped to the hospital's configured capacity.
* Specialists / equipment can only be set for capabilities the hospital offers (`caps` in `server/data/hospitals.js`).
* `lastUpdate` is set server-side; data confidence decays with age (live τ = 10 min, manual τ = 60 min).
* Hospitals with `feed: "none"` have no readiness data; the engine uses a neutral prior (60 %) and flags *verify by phone*.

## Adding a city
Add hospitals / hotspots / flood zones / fleet for the city to `server/data` and `server/engine/traffic.js`.
The matching engine (`server/engine/matching.js`) is capability-driven and contains no Mumbai-specific logic.
