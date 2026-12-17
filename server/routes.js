'use strict';
const express = require('express');
const st = require('./engine/state');
const { PROFILES, REDIRECT_PENALTY_MIN } = require('./engine/matching');
const T = require('./engine/traffic');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).then((d) => d !== undefined && res.json(d)).catch(next);

r.get('/config', wrap(() => ({
  prealertFields: st.PREALERT_FIELDS,
  types: Object.entries(PROFILES).map(([id, p]) => ({ id, label: p.label })),
  redirectPenaltyMin: REDIRECT_PENALTY_MIN,
  hotspots: T.HOTSPOTS, floodZones: T.FLOOD_ZONES,
  presets: [
    ['Borivali East', 19.2307, 72.8567], ['Kandivali (Thakur Village)', 19.2070, 72.8760], ['Andheri East (MIDC)', 19.1197, 72.8800],
    ['Powai (Hiranandani)', 19.1176, 72.9060], ['Kurla West', 19.0728, 72.8790], ['Ghatkopar East', 19.0860, 72.9120],
    ['Chembur', 19.0522, 72.8990], ['Dadar TT', 19.0178, 72.8478], ['Worli Naka', 19.0176, 72.8170],
    ['Colaba', 18.9067, 72.8147], ['Mulund West', 19.1726, 72.9425], ['Thane (Ghodbunder Rd)', 19.2500, 72.9700], ['Vashi Sector 17', 19.0770, 72.9980],
  ].map(([name, lat, lng]) => ({ name, lat, lng })),
})));

r.get('/state', wrap(() => ({
  sim: st.simView(),
  hospitals: st.S.hospitals.map(st.hospitalView),
  incidents: [...st.S.incidents.values()].map(st.incidentView).sort((a, b) => b.createdAt - a.createdAt),
  ambulances: st.S.ambulances,
})));
r.get('/hospitals', wrap(() => st.S.hospitals.map(st.hospitalView)));
r.post('/recommend', wrap(async (req) => {
  const { lat, lng, type, severity = 2 } = req.body || {};
  if (!PROFILES[type]) throw st.httpErr(400, 'Unknown incident type');
  if (!Number.isFinite(+lat) || !Number.isFinite(+lng)) throw st.httpErr(400, 'Invalid location');
  return st.recommend({ lat: +lat, lng: +lng, type, severity: +severity });
}));
r.post('/incidents', wrap(async (req, res) => { const v = await st.createIncident(req.body || {}); res.status(201); return v; }));
r.get('/incidents', wrap(() => [...st.S.incidents.values()].map(st.incidentView)));
r.get('/incidents/:id', wrap((req) => st.incidentView(st.getInc(req.params.id))));
r.post('/incidents/:id/redirect', wrap((req) => st.redirectIncident(req.params.id, (req.body || {}).hospitalId, (req.body || {}).reason)));
r.post('/incidents/:id/status', wrap((req) => st.crewStatus(req.params.id, (req.body || {}).status)));

r.get('/hospitals/:id/alerts', wrap((req) => {
  if (!st.hospById(req.params.id)) throw st.httpErr(404, 'Unknown hospital');
  st.audit(`hospital:${req.params.id}`, 'alerts.view', '');
  return [...st.S.incidents.values()].filter((i) => i.hospitalId === req.params.id).sort((a, b) => b.createdAt - a.createdAt).map(st.alertView);
}));
r.post('/hospitals/:id/readiness', wrap((req) => st.updateReadiness(req.params.id, req.body || {}, `hospital:${req.params.id}`)));
r.post('/hospitals/:id/alerts/:incId', wrap((req) => st.hospitalRespond(req.params.id, req.params.incId, (req.body || {}).action, String((req.body || {}).reason || '').slice(0, 80))));

r.get('/track/:token', wrap((req) => st.trackView(req.params.token)));
r.get('/sim', wrap(() => st.simView()));
r.post('/sim', wrap((req) => st.setSim(req.body || {})));
r.post('/sim/reset', wrap(() => { st.reset(); return st.simView(); }));
r.get('/audit', wrap(() => st.S.audit.slice(0, 100)));

module.exports = r;
