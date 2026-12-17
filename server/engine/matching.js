'use strict';
/**
 * Readiness-aware hospital matching.
 *
 * For each candidate hospital we estimate P(ready) = probability the hospital can actually start
 * definitive treatment on arrival, from the live feed (discounted by data freshness) blended with a
 * prior when the feed is stale or absent. We then rank by EXPECTED TIME TO DEFINITIVE CARE:
 *
 *     expected = ETA + (1 - P_ready) * REDIRECT_PENALTY
 *
 * i.e. a nearer hospital that is probably not ready loses to a farther one that is. Transparent,
 * city-agnostic (profiles + data are config), and every term is shown to the dispatcher.
 */
const { haversine } = require('./geo');

const REDIRECT_PENALTY_MIN = 24; // handover refusal + re-dispatch + 2nd trip (documented assumption)
const PRIOR_READY = 0.6; // P(requirement met) when we have no usable data
const P_OK = 0.97;
const P_NO = 0.04;

const LABEL = {
  cardiology: 'Cardiologist on duty', cathLab: 'Cath lab available', neurology: 'Neurologist on duty',
  ct: 'CT scanner available', neurosurgery: 'Neurosurgeon on duty', traumaTeam: 'Trauma team on duty',
  obstetrics: 'Obstetrician on duty', paediatrics: 'Paediatrician on duty', burnsUnit: 'Burns unit staffed',
  icu: 'ICU bed', nicu: 'NICU bed', erBays: 'ER bay', ventilators: 'Ventilator', blood: 'Blood stock (≥4 units)',
};

// kind: s=specialist on duty, e=equipment, c=count resource (held beds subtracted), b=blood
const PROFILES = {
  cardiac: { label: 'Cardiac / chest pain', needs: [['cardiology', 's'], ['cathLab', 'e'], ['icu', 'c', 2], ['erBays', 'c']] },
  stroke: { label: 'Stroke / neuro', needs: [['neurology', 's'], ['ct', 'e'], ['icu', 'c', 2], ['neurosurgery', 's', 3]] },
  trauma: { label: 'Major trauma', needs: [['traumaTeam', 's'], ['erBays', 'c'], ['blood', 'b'], ['icu', 'c', 2], ['neurosurgery', 's', 3]] },
  obstetric: { label: 'Obstetric emergency', needs: [['obstetrics', 's'], ['nicu', 'c'], ['blood', 'b'], ['erBays', 'c']] },
  paediatric: { label: 'Paediatric emergency', needs: [['paediatrics', 's'], ['icu', 'c', 2], ['erBays', 'c']] },
  burns: { label: 'Burns', needs: [['burnsUnit', 's'], ['icu', 'c', 2], ['erBays', 'c']] },
  respiratory: { label: 'Respiratory failure / sepsis', needs: [['ventilators', 'c', 2], ['icu', 'c'], ['erBays', 'c']] },
};
// required static capability for a need key (hospital must ever have it)
const CAP_FOR = { icu: null, erBays: null, ventilators: null, blood: null };

function freshness(feed, ageSec) {
  if (feed === 'none') return 0;
  const tau = feed === 'live' ? 600 : 3600;
  return Math.max(0.2, Math.exp(-Math.max(0, ageSec - 60) / tau));
}

function pReported(kind, key, live, holds) {
  if (kind === 's') return live.specialists[key] ? [P_OK, 'On duty'] : [P_NO, 'Not on duty'];
  if (kind === 'e') return live.equipment[key] ? [P_OK, 'Available'] : [P_NO, 'Unavailable'];
  if (kind === 'b') return live.bloodUnits >= 4 ? [P_OK, `${live.bloodUnits} units`] : [P_NO, `${live.bloodUnits} units`];
  const avail = (live.counts[key] || 0) - (holds[key] || 0);
  if (avail >= 2) return [P_OK, `${avail} free`];
  if (avail === 1) return [0.8, '1 free'];
  return [P_NO, 'None free'];
}

/** Evaluate one hospital for an incident type/severity. */
function evaluate(h, type, severity, nowMs, holds = {}) {
  const profile = PROFILES[type];
  const ageSec = (nowMs - h.lastUpdate) / 1000;
  const c = freshness(h.feed, ageSec);
  const reasons = [];
  const missing = [];
  let p = 1;
  for (const [key, kind, minSev] of profile.needs) {
    if (minSev && severity < minSev) continue;
    if (severity < 2 && ['icu', 'ventilators'].includes(key)) continue;
    const staticCap = !(key in CAP_FOR) && key !== 'blood';
    if (staticCap && !h.caps.includes(key)) {
      // Neurosurgery is a "nice to have" for stroke: only hard-exclude for non-optional needs.
      if (minSev) { reasons.push({ label: LABEL[key], state: 'warn', detail: 'Not offered here' }); p *= 0.7; continue; }
      missing.push(LABEL[key]);
      reasons.push({ label: LABEL[key], state: 'bad', detail: 'Not offered here' });
      continue;
    }
    let pr, detail, state;
    if (h.feed === 'none' || c === 0) {
      pr = PRIOR_READY; detail = 'No live feed — assumed'; state = 'unknown';
    } else {
      const [pp, d] = pReported(kind, key, h.live, holds);
      pr = c * pp + (1 - c) * PRIOR_READY;
      detail = d + (c < 0.7 ? ' (stale)' : '');
      state = pp >= 0.9 ? (c < 0.7 ? 'unknown' : 'ok') : pp >= 0.5 ? 'warn' : 'bad';
    }
    p *= pr;
    reasons.push({ label: LABEL[key], state, detail });
  }
  return { p: missing.length ? 0 : Math.max(0.02, p), confidence: c, reasons, missing, ageSec };
}

/**
 * Rank hospitals. `etas` is a Map(hospitalId -> route). `exclude` = ids already declined.
 */
function rank({ hospitals, origin, type, severity, nowMs, etas, holdsByHospital = {}, exclude = [] }) {
  const out = [];
  const excluded = [];
  for (const h of hospitals) {
    if (exclude.includes(h.id)) { excluded.push({ id: h.id, name: h.name, why: 'Declined this patient' }); continue; }
    const ev = evaluate(h, type, severity, nowMs, holdsByHospital[h.id] || {});
    if (ev.missing.length) { excluded.push({ id: h.id, name: h.name, why: `Missing: ${ev.missing.join(', ')}` }); continue; }
    const r = etas.get(h.id);
    const expected = r.durationMin + (1 - ev.p) * REDIRECT_PENALTY_MIN;
    out.push({
      hospitalId: h.id, name: h.name, area: h.area, type: h.type, feed: h.feed, lat: h.lat, lng: h.lng,
      straightKm: Math.round(haversine(origin, h) * 10) / 10,
      etaMin: r.durationMin, distanceKm: r.distanceKm, freeFlowMin: r.freeFlowMin, delays: r.delays,
      routeSource: r.source,
      pReady: Math.round(ev.p * 100) / 100, redirectRisk: Math.round((1 - ev.p) * 100),
      confidence: Math.round(ev.confidence * 100) / 100, dataAgeSec: Math.round(ev.ageSec),
      verifyByPhone: h.feed === 'none' || ev.confidence < 0.6,
      expectedMin: Math.round(expected * 10) / 10, reasons: ev.reasons,
    });
  }
  out.sort((a, b) => a.expectedMin - b.expectedMin);
  out.forEach((o, i) => (o.rank = i + 1));
  const nearest = [...out].sort((a, b) => a.etaMin - b.etaMin)[0] || null;
  return { ranked: out, excluded, nearestId: nearest ? nearest.hospitalId : null };
}

module.exports = { evaluate, rank, PROFILES, LABEL, REDIRECT_PENALTY_MIN, PRIOR_READY };
