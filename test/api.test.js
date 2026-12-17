'use strict';
process.env.NO_DRIFT = '1';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../server');
const st = require('../server/engine/state');

let server, base;
before(() => new Promise((res) => { server = createApp().listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; res(); }); }));
after(() => server.close());
const call = async (m, p, b) => {
  const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: await r.json() };
};
const BORIVALI = { lat: 19.2307, lng: 72.8567 };

test('health + config', async () => {
  assert.equal((await call('GET', '/healthz')).body.ok, true);
  const c = await call('GET', '/api/config');
  assert.ok(c.body.types.length >= 6);
});

test('recommend excludes hospitals lacking a cath lab for cardiac cases', async () => {
  await call('POST', '/api/sim/reset');
  const r = await call('POST', '/api/recommend', { ...BORIVALI, type: 'cardiac', severity: 3 });
  assert.equal(r.status, 200);
  assert.ok(r.body.ranked.length > 3);
  assert.ok(!r.body.ranked.find((x) => x.hospitalId === 'bhagwati'));
  assert.ok(r.body.excluded.find((x) => x.id === 'bhagwati' && /cath/i.test(x.why)));
  const sorted = [...r.body.ranked].sort((a, b) => a.expectedMin - b.expectedMin);
  assert.deepEqual(r.body.ranked.map((x) => x.hospitalId), sorted.map((x) => x.hospitalId));
});

test('readiness beats proximity: a hospital with no ICU bed drops down the ranking', async () => {
  await call('POST', '/api/sim/reset');
  const before = (await call('POST', '/api/recommend', { lat: 19.0178, lng: 72.8478, type: 'cardiac', severity: 3 })).body;
  const top = before.ranked[0];
  const h = st.hospById(top.hospitalId);
  await call('POST', `/api/hospitals/${top.hospitalId}/readiness`, { counts: { icu: 0 }, specialists: { cardiology: false } });
  const after = (await call('POST', '/api/recommend', { lat: 19.0178, lng: 72.8478, type: 'cardiac', severity: 3 })).body;
  const idx = after.ranked.findIndex((x) => x.hospitalId === top.hospitalId);
  assert.ok(idx > 0, `${h.name} should no longer rank first`);
  assert.ok(after.ranked[idx].redirectRisk > 50);
});

test('stale / missing feed lowers confidence and flags phone verification', async () => {
  await call('POST', '/api/sim/reset');
  const r = (await call('POST', '/api/recommend', { lat: 18.94, lng: 72.835, type: 'trauma', severity: 3 })).body;
  const sg = r.ranked.find((x) => x.hospitalId === 'stgeorge');
  assert.ok(sg.verifyByPhone);
  assert.equal(sg.confidence, 0);
});

test('monsoon + peak hour increase ETA and flag waterlogging', async () => {
  await call('POST', '/api/sim/reset');
  await call('POST', '/api/sim', { hourOverride: 14 });
  const dry = (await call('POST', '/api/recommend', { lat: 19.0728, lng: 72.879, type: 'trauma', severity: 3 })).body;
  await call('POST', '/api/sim', { hourOverride: 18.5, monsoon: true });
  const wet = (await call('POST', '/api/recommend', { lat: 19.0728, lng: 72.879, type: 'trauma', severity: 3 })).body;
  const a = dry.ranked.find((x) => x.hospitalId === 'sion'); const b = wet.ranked.find((x) => x.hospitalId === 'sion');
  assert.ok(b.etaMin > a.etaMin * 1.4);
  assert.ok(wet.ranked.some((x) => x.delays.some((d) => d.kind === 'flood')));
  assert.ok(wet.context.monsoon);
});

test('incident lifecycle: dispatch, minimised pre-alert, decline -> auto redirect, handover', async () => {
  await call('POST', '/api/sim/reset');
  await call('POST', '/api/sim', { hourOverride: 14 });
  const c = await call('POST', '/api/incidents', {
    ...BORIVALI, type: 'stroke', severity: 3,
    patient: { ageBand: '61-75', sex: 'M', complaint: 'Facial droop', onsetMin: 40, gcs: 13, bp: '180/100', name: 'Rahul Sharma', phone: '9999999999', ecg: 'STEMI' },
  });
  assert.equal(c.status, 201);
  const inc = c.body;
  const first = inc.hospital.id;
  // privacy: hospital view must not carry identifiers or irrelevant fields
  const alerts = (await call('GET', `/api/hospitals/${first}/alerts`)).body;
  const a = alerts.find((x) => x.incidentId === inc.id);
  assert.ok(a);
  assert.deepEqual(Object.keys(a.payload).sort(), ['ageBand', 'bp', 'complaint', 'gcs', 'onsetMin', 'sex']);
  assert.ok(!JSON.stringify(a).match(/Rahul|9999999999|scene/));
  // family tracking has no clinical data
  const t = (await call('GET', `/api/track/${inc.trackToken}`)).body;
  assert.ok(!JSON.stringify(t).match(/stroke|gcs|complaint/i));
  // simulate drive
  st.tick(60 * 5);
  const mid = (await call('GET', `/api/incidents/${inc.id}`)).body;
  assert.ok(mid.progress > 0 && mid.etaMin < inc.etaMin);
  // hospital declines => auto redirect to a different hospital
  const d = await call('POST', `/api/hospitals/${first}/alerts/${inc.id}`, { action: 'decline', reason: 'No ICU bed' });
  assert.equal(d.status, 200);
  const after = (await call('GET', `/api/incidents/${inc.id}`)).body;
  assert.notEqual(after.hospital.id, first);
  assert.deepEqual(after.declined, [first]);
  assert.equal(after.progress, 0);
  // another hospital cannot respond to this alert
  const bad = await call('POST', `/api/hospitals/${first}/alerts/${inc.id}`, { action: 'accept' });
  assert.equal(bad.status, 403);
  // drive to arrival, handover
  st.tick(60 * 90);
  assert.equal((await call('GET', `/api/incidents/${inc.id}`)).body.status, 'arrived');
  const h = await call('POST', `/api/incidents/${inc.id}/status`, { status: 'handover' });
  assert.equal(h.body.status, 'completed');
});

test('validation: bad inputs rejected', async () => {
  assert.equal((await call('POST', '/api/incidents', { lat: 51, lng: 0, type: 'cardiac' })).status, 400);
  assert.equal((await call('POST', '/api/incidents', { ...BORIVALI, type: 'nope' })).status, 400);
  assert.equal((await call('POST', '/api/sim', { speed: 7 })).status, 400);
  assert.equal((await call('GET', '/api/track/zzz')).status, 404);
});

test('bed holds prevent over-booking of the last ICU bed', async () => {
  await call('POST', '/api/sim/reset');
  await call('POST', '/api/sim', { hourOverride: 14 });
  const loc = { lat: 19.0178, lng: 72.8478 };
  const r1 = (await call('POST', '/api/recommend', { ...loc, type: 'respiratory', severity: 3 })).body.ranked[0];
  await call('POST', `/api/hospitals/${r1.hospitalId}/readiness`, { counts: { icu: 1, ventilators: 1, erBays: 3 } });
  const a = await call('POST', '/api/incidents', { ...loc, type: 'respiratory', severity: 3, hospitalId: r1.hospitalId });
  assert.equal(a.status, 201);
  const r2 = (await call('POST', '/api/recommend', { ...loc, type: 'respiratory', severity: 3 })).body.ranked.find((x) => x.hospitalId === r1.hospitalId);
  assert.ok(r2.redirectRisk > 50, 'last bed is held, so risk for a second patient is high');
});
