'use strict';
const crypto = require('crypto');
const { HOSPITALS, SPECIALISTS, EQUIPMENT } = require('../data/hospitals');
const { route } = require('./routing');
const { rank, evaluate, PROFILES } = require('./matching');
const { along, tailFrom, haversine } = require('./geo');
const T = require('./traffic');

// ---------- helpers ----------
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const RETENTION_MIN = Number(process.env.RETENTION_MIN || 60); // purge closed incidents after N sim-minutes
const AMBULANCES_SEED = [
  ['MH-108-01', '108 (State EMS)', 19.0176, 72.8562], ['MH-108-02', '108 (State EMS)', 19.1136, 72.8697],
  ['MH-108-03', '108 (State EMS)', 19.2183, 72.8641], ['MH-108-04', '108 (State EMS)', 19.0728, 72.8826],
  ['BMC-AMB-11', 'BMC', 18.9667, 72.8333], ['BMC-AMB-12', 'BMC', 19.0544, 72.8403],
  ['PVT-ALS-21', 'Private ALS', 19.1197, 72.8464], ['PVT-ALS-22', 'Private ALS', 19.1663, 72.9490],
  ['PVT-ALS-23', 'Private ALS', 19.0330, 73.0297], ['BMC-AMB-13', 'BMC', 19.0990, 72.9100],
];

const S = {};
function reset() {
  const rnd = mulberry32(20240612);
  const now = Date.now();
  S.sim = { speed: 1, monsoon: false, hourOverride: null };
  S.incSeq = 1000;
  S.incidents = new Map();
  S.audit = [];
  S.simClockMs = now; // advances with sim speed
  S.hospitals = HOSPITALS.map((h) => {
    const specialists = {};
    SPECIALISTS.forEach((k) => (specialists[k] = h.caps.includes(k) ? rnd() < 0.88 : false));
    const equipment = {};
    EQUIPMENT.forEach((k) => (equipment[k] = h.caps.includes(k) ? rnd() < 0.9 : false));
    const frac = () => 0.15 + rnd() * 0.55;
    const counts = {
      icu: Math.round(h.icu * frac()), nicu: Math.round(h.nicu * frac()),
      erBays: Math.max(1, Math.round(h.er * frac())), ventilators: Math.round(h.vent * frac()),
    };
    const lastUpdate = h.feed === 'live' ? now - rnd() * 30000 : h.feed === 'manual' ? now - (3 + rnd() * 40) * 60000 : 0;
    return {
      ...h, caps: [...h.caps], lastUpdate,
      capacity: { icu: h.icu, nicu: h.nicu, erBays: h.er, ventilators: h.vent },
      live: { specialists, equipment, counts, bloodUnits: Math.round(2 + rnd() * 14) },
    };
  });
  S.ambulances = AMBULANCES_SEED.map(([id, operator, lat, lng]) => ({ id, operator, lat, lng, status: 'available', incidentId: null }));
}
reset();

const nowMs = () => S.simClockMs;
function currentHour() {
  if (S.sim.hourOverride != null) return S.sim.hourOverride;
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(S.simClockMs));
  const hh = Number(f.find((p) => p.type === 'hour').value) % 24;
  const mm = Number(f.find((p) => p.type === 'minute').value);
  return hh + mm / 60;
}
function audit(actor, action, detail) {
  S.audit.unshift({ ts: nowMs(), actor, action, detail });
  if (S.audit.length > 300) S.audit.pop();
}
function holdsFor(hospitalId, exceptIncident) {
  const holds = {};
  for (const inc of S.incidents.values()) {
    if (inc.hospitalId !== hospitalId || inc.id === exceptIncident) continue;
    if (!['en_route', 'arrived'].includes(inc.status)) continue;
    for (const k of inc.hold || []) holds[k] = (holds[k] || 0) + 1;
  }
  return holds;
}
function allHolds() {
  const out = {};
  S.hospitals.forEach((h) => (out[h.id] = holdsFor(h.id)));
  return out;
}
const hospById = (id) => S.hospitals.find((h) => h.id === id);

// ---------- views ----------
function hospitalView(h) {
  const holds = holdsFor(h.id);
  const ageSec = h.feed === 'none' ? null : Math.round((nowMs() - h.lastUpdate) / 1000);
  const view = {
    id: h.id, name: h.name, area: h.area, type: h.type, lat: h.lat, lng: h.lng, feed: h.feed, caps: h.caps,
    capacity: h.capacity, lastUpdate: h.lastUpdate || null, dataAgeSec: ageSec, holds,
    inbound: [...S.incidents.values()].filter((i) => i.hospitalId === h.id && ['en_route', 'arrived'].includes(i.status)).length,
  };
  if (h.feed !== 'none') view.live = h.live;
  const conf = h.feed === 'none' ? 0 : Math.max(0.2, Math.exp(-Math.max(0, ageSec - 60) / (h.feed === 'live' ? 600 : 3600)));
  view.confidence = Math.round(conf * 100) / 100;
  // headline readiness for map colouring (generic emergency readiness)
  if (h.feed === 'none') view.status = 'unknown';
  else {
    const icuFree = h.live.counts.icu - (holds.icu || 0);
    view.status = conf < 0.5 ? 'stale' : icuFree <= 0 || h.live.counts.erBays <= 0 ? 'busy' : icuFree <= 2 ? 'limited' : 'ready';
  }
  return view;
}

// minimum-necessary pre-alert payload per incident type (DPDP Act purpose limitation)
const PREALERT_FIELDS = {
  cardiac: ['ageBand', 'sex', 'complaint', 'onsetMin', 'ecg', 'hr', 'bp', 'spo2', 'flags'],
  stroke: ['ageBand', 'sex', 'complaint', 'onsetMin', 'gcs', 'bp', 'glucose', 'flags'],
  trauma: ['ageBand', 'sex', 'complaint', 'mechanism', 'gcs', 'hr', 'bp', 'spo2', 'flags'],
  obstetric: ['ageBand', 'complaint', 'gestWeeks', 'bleeding', 'hr', 'bp', 'flags'],
  paediatric: ['ageBand', 'sex', 'complaint', 'hr', 'spo2', 'gcs', 'flags'],
  burns: ['ageBand', 'sex', 'complaint', 'burnPct', 'spo2', 'flags'],
  respiratory: ['ageBand', 'sex', 'complaint', 'spo2', 'hr', 'bp', 'flags'],
};
const PATIENT_VALIDATORS = {
  ageBand: (v) => ['<1', '1-5', '6-17', '18-40', '41-60', '61-75', '75+'].includes(v),
  sex: (v) => ['M', 'F', 'O'].includes(v),
  complaint: (v) => typeof v === 'string' && v.length <= 60,
  onsetMin: (v) => Number.isFinite(+v) && +v >= 0 && +v <= 2880,
  ecg: (v) => ['STEMI', 'No ST elevation', 'Not done'].includes(v),
  hr: (v) => Number.isFinite(+v) && +v >= 0 && +v <= 300,
  bp: (v) => /^\d{2,3}\/\d{2,3}$/.test(v),
  spo2: (v) => Number.isFinite(+v) && +v >= 0 && +v <= 100,
  gcs: (v) => Number.isFinite(+v) && +v >= 3 && +v <= 15,
  glucose: (v) => Number.isFinite(+v) && +v >= 0 && +v <= 1000,
  mechanism: (v) => ['Road traffic accident', 'Fall from height', 'Assault / penetrating', 'Train accident', 'Other'].includes(v),
  gestWeeks: (v) => Number.isFinite(+v) && +v >= 4 && +v <= 45,
  bleeding: (v) => ['None', 'Mild', 'Heavy'].includes(v),
  burnPct: (v) => Number.isFinite(+v) && +v >= 0 && +v <= 100,
  flags: (v) => Array.isArray(v) && v.length <= 6 && v.every((x) => typeof x === 'string' && x.length <= 30),
};
function minimiseForHospital(type, patient = {}) {
  const out = {};
  for (const f of PREALERT_FIELDS[type] || []) {
    const v = patient[f];
    if (v === undefined || v === null || v === '') continue;
    if (PATIENT_VALIDATORS[f] && PATIENT_VALIDATORS[f](v)) out[f] = v;
  }
  return out;
}

function etaNow(inc) {
  return Math.round(Math.max(0, (1 - inc.progress) * inc.route.durationMin) * 10) / 10;
}
function position(inc) {
  return along(inc.route.points, inc.progress);
}

/** Full view for dispatch/crew. */
function incidentView(inc) {
  const h = hospById(inc.hospitalId);
  return {
    id: inc.id, type: inc.type, typeLabel: PROFILES[inc.type].label, severity: inc.severity,
    status: inc.status, createdAt: inc.createdAt, scene: inc.scene, patientRef: inc.patientRef,
    patient: inc.patient, ambulance: inc.ambulanceId, hospital: h ? { id: h.id, name: h.name, area: h.area, lat: h.lat, lng: h.lng, feed: h.feed } : null,
    progress: Math.round(inc.progress * 1000) / 1000, etaMin: etaNow(inc), position: position(inc),
    route: { distanceKm: inc.route.distanceKm, durationMin: inc.route.durationMin, delays: inc.route.delays, source: inc.route.source, points: tailFrom(inc.route.points, inc.progress) },
    alert: { status: inc.alert.status, declineReason: inc.alert.declineReason || null, updates: inc.alert.updates, sentAt: inc.alert.sentAt },
    warning: inc.warning || null, timeline: inc.timeline, declined: inc.declined, trackToken: inc.trackToken,
    expectedMin: inc.expectedMin, redirectRisk: inc.redirectRisk,
  };
}
/** Limited view for the receiving hospital: minimised clinical payload, no scene/dispatch internals. */
function alertView(inc) {
  return {
    incidentId: inc.id, patientRef: inc.patientRef, type: inc.type, typeLabel: PROFILES[inc.type].label,
    severity: inc.severity, status: inc.status, etaMin: etaNow(inc), alert: inc.alert,
    payload: minimiseForHospital(inc.type, inc.patient), ambulance: inc.ambulanceId, prepare: prepareChecklist(inc.type, inc.severity),
  };
}
function prepareChecklist(type, sev) {
  const m = {
    cardiac: ['Alert cardiology + cath lab team', 'Keep ECG machine & defibrillator at bay', 'Reserve CCU/ICU bed'],
    stroke: ['Activate stroke team', 'Hold CT slot — direct from ambulance', 'Prepare thrombolysis protocol'],
    trauma: ['Activate trauma team', 'Cross-match / hold blood (O-neg ready)', 'Alert OT & radiology'],
    obstetric: ['Alert obstetrician & anaesthetist', 'Prepare OT / labour room', 'Alert NICU; hold blood'],
    paediatric: ['Alert paediatrician', 'Paediatric resus trolley at bay', 'Reserve paediatric ICU bed'],
    burns: ['Alert burns / plastics team', 'Prepare fluid resuscitation', 'Reserve ICU bed'],
    respiratory: ['Alert intensivist', 'Prepare ventilator & airway kit', 'Reserve ICU bed'],
  }[type] || [];
  return sev >= 3 ? m : m.slice(0, 2);
}
function holdKeys(type, severity) {
  const keys = [];
  for (const [k, kind, minSev] of PROFILES[type].needs) {
    if (kind !== 'c') continue;
    if (minSev && severity < minSev) continue;
    if (severity < 2 && ['icu', 'ventilators'].includes(k)) continue;
    keys.push(k);
  }
  return keys;
}

// ---------- recommendation ----------
async function recommend({ lat, lng, type, severity, exclude = [], exceptIncident }) {
  const origin = { lat, lng };
  const hour = currentHour();
  const opts = { hour, monsoon: S.sim.monsoon };
  const etas = new Map();
  await Promise.all(S.hospitals.map(async (h) => etas.set(h.id, await route(origin, h, opts))));
  const holds = {};
  S.hospitals.forEach((h) => (holds[h.id] = holdsFor(h.id, exceptIncident)));
  const result = rank({ hospitals: S.hospitals, origin, type, severity, nowMs: nowMs(), etas, holdsByHospital: holds, exclude });
  const top = result.ranked[0];
  const nearest = result.ranked.find((r) => r.hospitalId === result.nearestId);
  let insight = null;
  if (top && nearest) {
    insight = top.hospitalId === nearest.hospitalId
      ? `${top.name} is both the nearest eligible and the most ready option.`
      : `Nearest eligible is ${nearest.name} (${nearest.etaMin} min) but with ${nearest.redirectRisk}% redirect risk. ${top.name} saves ~${Math.max(0, Math.round((nearest.expectedMin - top.expectedMin) * 10) / 10)} min expected time to definitive care.`;
  }
  return {
    context: { hour: Math.round(hour * 100) / 100, period: T.periodLabel(hour), monsoon: S.sim.monsoon, generalFactor: T.generalFactor(hour) },
    ...result, insight,
    advisory: 'Decision support only — the crew and dispatcher retain full clinical and operational judgement.',
    fallback: result.ranked.length ? null : 'No eligible hospital found. Stabilise at the nearest emergency department and contact dispatch.',
  };
}

// ---------- incident lifecycle ----------
function addTimeline(inc, text, kind = 'info') {
  inc.timeline.push({ ts: nowMs(), text, kind });
}
function pushAlertUpdate(inc, note) {
  inc.alert.updates.push({ ts: nowMs(), etaMin: etaNow(inc), note });
}
function sanitisePatient(type, p = {}) {
  const out = {};
  for (const [k, v] of Object.entries(p)) {
    if (v === '' || v === null || v === undefined) continue;
    if (PATIENT_VALIDATORS[k] && PATIENT_VALIDATORS[k](v)) out[k] = ['onsetMin', 'hr', 'spo2', 'gcs', 'glucose', 'gestWeeks', 'burnPct'].includes(k) ? +v : v;
  }
  return out;
}

function nearestAvailableAmbulance(scene) {
  return S.ambulances.filter((a) => a.status === 'available').sort((a, b) => haversine(a, scene) - haversine(b, scene))[0];
}

async function createIncident({ lat, lng, type, severity = 2, patient = {}, hospitalId = null, actor = 'dispatch' }) {
  if (!PROFILES[type]) throw httpErr(400, 'Unknown incident type');
  if (![1, 2, 3].includes(+severity)) throw httpErr(400, 'Severity must be 1, 2 or 3');
  if (!Number.isFinite(+lat) || !Number.isFinite(+lng)) throw httpErr(400, 'Invalid location');
  if (+lat < 18.8 || +lat > 19.4 || +lng < 72.7 || +lng > 73.2) throw httpErr(400, 'Location outside the Mumbai Metropolitan Region service area');
  severity = +severity; lat = +lat; lng = +lng;
  const amb = nearestAvailableAmbulance({ lat, lng });
  if (!amb) throw httpErr(409, 'No ambulance available — all units are assigned');
  const rec = await recommend({ lat, lng, type, severity });
  let pick = rec.ranked[0];
  let overridden = false;
  if (hospitalId) {
    const chosen = rec.ranked.find((r) => r.hospitalId === hospitalId);
    if (!chosen) throw httpErr(400, 'Selected hospital is not eligible for this incident type');
    overridden = chosen !== pick;
    pick = chosen;
  }
  if (!pick) throw httpErr(409, rec.fallback);
  const r = await route({ lat, lng }, hospById(pick.hospitalId), { hour: currentHour(), monsoon: S.sim.monsoon });
  const id = `INC-${++S.incSeq}`;
  const inc = {
    id, type, severity, status: 'en_route', createdAt: nowMs(), scene: { lat, lng },
    patientRef: `P-${crypto.randomInt(1000, 9999)}`, patient: sanitisePatient(type, patient),
    ambulanceId: amb.id, hospitalId: pick.hospitalId, route: r, progress: 0, declined: [], timeline: [],
    trackToken: crypto.randomBytes(5).toString('hex'), hold: holdKeys(type, severity),
    expectedMin: pick.expectedMin, redirectRisk: pick.redirectRisk, announced: {},
    alert: { status: 'pending', sentAt: nowMs(), updates: [] },
  };
  amb.status = 'en_route'; amb.incidentId = id; amb.lat = lat; amb.lng = lng;
  addTimeline(inc, `Incident created: ${PROFILES[type].label}, severity ${severity}. Unit ${amb.id} (${amb.operator}) assigned.`);
  addTimeline(inc, `${overridden ? 'Dispatcher selected' : 'Recommended'} ${pick.name} — ETA ${pick.etaMin} min, redirect risk ${pick.redirectRisk}%.`);
  pushAlertUpdate(inc, 'Initial pre-alert sent');
  S.incidents.set(id, inc);
  audit(actor, 'incident.create', `${id} -> ${pick.hospitalId}${overridden ? ' (override)' : ''}`);
  return incidentView(inc);
}

async function reroute(inc, { newHospitalId, reason, actor }) {
  const from = position(inc);
  const target = hospById(newHospitalId);
  const r = await route(from, target, { hour: currentHour(), monsoon: S.sim.monsoon });
  const old = hospById(inc.hospitalId);
  inc.hospitalId = newHospitalId; inc.route = r; inc.progress = 0; inc.warning = null; inc.announced = {};
  inc.status = 'en_route';
  inc.alert = { status: 'pending', sentAt: nowMs(), updates: [] };
  pushAlertUpdate(inc, `Re-routed from ${old.name}: ${reason}`);
  addTimeline(inc, `Redirected ${old.name} → ${target.name} (${reason}). New ETA ${r.durationMin} min.`, 'warn');
  audit(actor, 'incident.redirect', `${inc.id} ${old.id} -> ${target.id}: ${reason}`);
}

async function redirectIncident(id, hospitalId, reason, actor = 'dispatch') {
  const inc = getInc(id);
  if (!['en_route', 'arrived'].includes(inc.status)) throw httpErr(409, 'Incident is closed');
  if (inc.hospitalId === hospitalId) throw httpErr(400, 'Already routed to this hospital');
  const h = hospById(hospitalId);
  if (!h) throw httpErr(404, 'Unknown hospital');
  const ev = evaluate(h, inc.type, inc.severity, nowMs(), holdsFor(h.id, inc.id));
  if (ev.missing.length) throw httpErr(400, `Hospital cannot treat this case: ${ev.missing.join(', ')}`);
  await reroute(inc, { newHospitalId: hospitalId, reason: reason || 'dispatcher redirect', actor });
  return incidentView(inc);
}

async function hospitalRespond(hospitalId, incidentId, action, reason) {
  const inc = getInc(incidentId);
  if (inc.hospitalId !== hospitalId) throw httpErr(403, 'This alert is not addressed to your hospital');
  if (!['ack', 'accept', 'decline'].includes(action)) throw httpErr(400, 'Invalid action');
  const h = hospById(hospitalId);
  if (action === 'ack') { inc.alert.status = inc.alert.status === 'accepted' ? 'accepted' : 'acknowledged'; addTimeline(inc, `${h.name} acknowledged the pre-alert.`); }
  if (action === 'accept') { inc.alert.status = 'accepted'; addTimeline(inc, `${h.name} confirmed readiness — team standing by.`, 'ok'); }
  audit(`hospital:${hospitalId}`, `alert.${action}`, `${incidentId}${reason ? ': ' + reason : ''}`);
  if (action === 'decline') {
    inc.declined.push(hospitalId);
    inc.alert.status = 'declined'; inc.alert.declineReason = reason || 'No capacity';
    addTimeline(inc, `${h.name} declined: ${inc.alert.declineReason}.`, 'bad');
    const from = position(inc);
    const rec = await recommend({ lat: from.lat, lng: from.lng, type: inc.type, severity: inc.severity, exclude: inc.declined, exceptIncident: inc.id });
    if (!rec.ranked.length) {
      inc.warning = { message: 'No alternative hospital eligible. Contact dispatch — stabilise at nearest ED.', alternative: null };
      inc.status = 'en_route';
    } else {
      const next = rec.ranked[0];
      inc.expectedMin = next.expectedMin; inc.redirectRisk = next.redirectRisk;
      await reroute(inc, { newHospitalId: next.hospitalId, reason: `auto-redirect after decline (${inc.alert.declineReason}) — crew may override`, actor: 'system' });
    }
  }
  return alertView(inc);
}

function crewStatus(incidentId, status) {
  const inc = getInc(incidentId);
  if (status === 'arrived') {
    if (inc.status !== 'en_route') throw httpErr(409, 'Not en route');
    inc.status = 'arrived'; inc.progress = 1; addTimeline(inc, 'Ambulance arrived at hospital.', 'ok');
  } else if (status === 'handover') {
    if (!['en_route', 'arrived'].includes(inc.status)) throw httpErr(409, 'Already closed');
    inc.status = 'completed'; inc.closedAt = nowMs(); inc.warning = null;
    addTimeline(inc, 'Patient handed over to the receiving team. Incident closed.', 'ok');
    const amb = S.ambulances.find((a) => a.id === inc.ambulanceId);
    if (amb) { Object.assign(amb, { status: 'available', incidentId: null }); const h = hospById(inc.hospitalId); amb.lat = h.lat; amb.lng = h.lng; }
  } else throw httpErr(400, 'Invalid status');
  audit('crew', `status.${status}`, incidentId);
  return incidentView(inc);
}

function checkViability(inc) {
  if (!['en_route'].includes(inc.status)) return;
  const h = hospById(inc.hospitalId);
  const ev = evaluate(h, inc.type, inc.severity, nowMs(), holdsFor(h.id, inc.id));
  const bad = h.feed !== 'none' && ev.p < 0.3;
  if (bad && !inc.warning) {
    inc.warning = { message: `Readiness at ${h.name} has dropped (est. ${Math.round(ev.p * 100)}% ready). Consider redirect.`, alternative: null, at: nowMs() };
    addTimeline(inc, inc.warning.message, 'warn');
    recommend({ lat: position(inc).lat, lng: position(inc).lng, type: inc.type, severity: inc.severity, exclude: [h.id], exceptIncident: inc.id })
      .then((rec) => { if (inc.warning && rec.ranked[0]) inc.warning.alternative = { hospitalId: rec.ranked[0].hospitalId, name: rec.ranked[0].name, etaMin: rec.ranked[0].etaMin, expectedMin: rec.ranked[0].expectedMin }; })
      .catch(() => {});
  } else if (!bad && inc.warning && !inc.warning.manual) {
    inc.warning = null;
  }
}

function updateReadiness(hospitalId, patch, actor) {
  const h = hospById(hospitalId);
  if (!h) throw httpErr(404, 'Unknown hospital');
  const num = (v, max) => Math.min(max, Math.max(0, Math.round(+v)));
  if (h.feed === 'none') { // first manual submission onboards the hospital
    h.feed = 'manual';
    audit(actor, 'feed.onboard', hospitalId);
  }
  if (patch.counts) for (const k of Object.keys(h.live.counts)) if (patch.counts[k] != null) h.live.counts[k] = num(patch.counts[k], h.capacity[k]);
  if (patch.specialists) for (const k of SPECIALISTS) if (h.caps.includes(k) && patch.specialists[k] != null) h.live.specialists[k] = !!patch.specialists[k];
  if (patch.equipment) for (const k of EQUIPMENT) if (h.caps.includes(k) && patch.equipment[k] != null) h.live.equipment[k] = !!patch.equipment[k];
  if (patch.bloodUnits != null) h.live.bloodUnits = num(patch.bloodUnits, 99);
  h.lastUpdate = nowMs();
  audit(actor, 'readiness.update', hospitalId);
  for (const inc of S.incidents.values()) if (inc.hospitalId === hospitalId) checkViability(inc);
  return hospitalView(h);
}

// ---------- simulation ----------
let driftAcc = 0;
function tick(dtSec) {
  const simSec = dtSec * S.sim.speed;
  S.simClockMs += simSec * 1000;
  const simMin = simSec / 60;
  // ambulances
  for (const inc of S.incidents.values()) {
    if (inc.status === 'en_route') {
      inc.progress = Math.min(1, inc.progress + simMin / inc.route.durationMin);
      const eta = etaNow(inc);
      for (const m of [10, 5, 2]) {
        if (eta <= m && !inc.announced[m] && inc.route.durationMin > m) {
          inc.announced[m] = true;
          pushAlertUpdate(inc, `ETA update: ~${Math.max(1, Math.round(eta))} min`);
          if (m === 5) checkViability(inc);
        }
      }
      const amb = S.ambulances.find((a) => a.id === inc.ambulanceId);
      if (amb) { const p = position(inc); amb.lat = p.lat; amb.lng = p.lng; }
      if (inc.progress >= 1) {
        inc.status = 'arrived';
        addTimeline(inc, `Ambulance arrived at ${hospById(inc.hospitalId).name}.`, 'ok');
      }
    } else if (['completed'].includes(inc.status) && nowMs() - inc.closedAt > RETENTION_MIN * 60000) {
      S.incidents.delete(inc.id); // retention: purge closed incident data
      audit('system', 'retention.purge', inc.id);
    }
  }
  // readiness drift for live feeds (every ~8 sim-seconds-equivalent real seconds)
  driftAcc += dtSec;
  if (driftAcc >= 8 && !process.env.NO_DRIFT) {
    driftAcc = 0;
    for (const h of S.hospitals) {
      if (h.feed !== 'live') continue;
      const k = ['icu', 'nicu', 'erBays', 'ventilators'][Math.floor(Math.random() * 4)];
      const d = Math.random() < 0.5 ? -1 : 1;
      if (Math.random() < 0.5) h.live.counts[k] = Math.min(h.capacity[k], Math.max(0, h.live.counts[k] + d));
      if (Math.random() < 0.04) { const s = SPECIALISTS.filter((x) => h.caps.includes(x)); const sk = s[Math.floor(Math.random() * s.length)]; h.live.specialists[sk] = !h.live.specialists[sk]; }
      h.lastUpdate = nowMs();
      for (const inc of S.incidents.values()) if (inc.hospitalId === h.id) checkViability(inc);
    }
  }
}

// ---------- misc ----------
function httpErr(status, message) { const e = new Error(message); e.status = status; return e; }
function getInc(id) { const i = S.incidents.get(id); if (!i) throw httpErr(404, 'Incident not found'); return i; }
function trackView(token) {
  const inc = [...S.incidents.values()].find((i) => i.trackToken === token);
  if (!inc) throw httpErr(404, 'Tracking code not found or expired');
  const h = hospById(inc.hospitalId);
  // Families see destination + ETA only: no clinical data, no scene location.
  return { ref: inc.patientRef, status: inc.status, hospital: { name: h.name, area: h.area, lat: h.lat, lng: h.lng }, etaMin: Math.round(etaNow(inc)), position: position(inc), updatedAt: nowMs(), changes: inc.declined.length };
}
function setSim(patch) {
  if (patch.speed != null) { if (![1, 5, 15, 30, 60].includes(+patch.speed)) throw httpErr(400, 'speed must be 1,5,15,30,60'); S.sim.speed = +patch.speed; }
  if (patch.monsoon != null) S.sim.monsoon = !!patch.monsoon;
  if (patch.hourOverride !== undefined) {
    if (patch.hourOverride === null || patch.hourOverride === 'auto') S.sim.hourOverride = null;
    else { const v = +patch.hourOverride; if (!(v >= 0 && v < 24)) throw httpErr(400, 'hourOverride 0-23.99'); S.sim.hourOverride = v; }
  }
  return simView();
}
function simView() {
  const hour = currentHour();
  return { ...S.sim, clockMs: S.simClockMs, hour: Math.round(hour * 100) / 100, period: T.periodLabel(hour), generalFactor: T.generalFactor(hour) };
}

module.exports = {
  PREALERT_FIELDS, S, reset, tick, httpErr, recommend, createIncident, redirectIncident, hospitalRespond, crewStatus, updateReadiness,
  hospitalView, incidentView, alertView, trackView, setSim, simView, hospById, getInc, audit, nowMs, currentHour,
};
