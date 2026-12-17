'use strict';
/* Golden Hour — vanilla JS single-page app (no build step). */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtT = (ms) => new Date(ms).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
const mins = (m) => (m < 1 ? '<1' : Math.round(m));

const A = { cfg: null, data: null, tab: 'dispatch', form: { type: 'cardiac', severity: 2, scene: null, patient: {} }, rec: null, selRec: null, openTl: new Set(), offline: false, queue: [], lastSync: Date.now(), cache: {}, track: null };
try { A.queue = JSON.parse(localStorage.getItem('gh.queue') || '[]'); } catch { A.queue = []; }

// ---------- API ----------
async function api(method, path, body) {
  const r = await fetch('/api' + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || r.statusText); e.status = r.status; throw e; }
  return j;
}
function toast(msg, kind = '') {
  const t = document.createElement('div'); t.className = 'toast ' + kind; t.textContent = msg;
  $('#toasts').appendChild(t); setTimeout(() => t.remove(), 4200);
}
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, 'bad'); } };
function setHTML(el, html) { if (el._h !== html) { el.innerHTML = html; el._h = html; } }
function modal(html) { $('#modalBox').innerHTML = html; $('#modal').classList.remove('hidden'); }
function closeModal() { $('#modal').classList.add('hidden'); }
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });

// ---------- maps ----------
const M = {};
function mkMap(id, view) {
  if (M[id]) return M[id];
  const map = L.map(id, { zoomControl: true, attributionControl: true }).setView([19.07, 72.88], 11);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap contributors' }).addTo(map);
  M[id] = { map, hospitals: {}, layers: L.layerGroup().addTo(map), routes: L.layerGroup().addTo(map), over: L.layerGroup().addTo(map) };
  return M[id];
}
const mkIcon = (cls, txt = '') => L.divIcon({ className: '', html: `<div class="mk ${cls}">${txt}</div>`, iconSize: [26, 26], iconAnchor: [13, 13] });

function drawOverlays() {
  const m = M['map-dispatch']; if (!m) return;
  m.over.clearLayers();
  if ($('#ovHot').checked) A.cfg.hotspots.forEach((h) => L.circle([h.lat, h.lng], { radius: h.r * 1000, color: '#d69e2e', weight: 1, fillOpacity: .09, interactive: true }).bindTooltip(`Congestion corridor: ${h.name}`).addTo(m.over));
  if ($('#ovFlood').checked) A.cfg.floodZones.forEach((z) => L.circle([z.lat, z.lng], { radius: z.r * 1000, color: '#2b6cb0', weight: A.data?.sim.monsoon ? 2 : 1, dashArray: A.data?.sim.monsoon ? null : '4', fillOpacity: A.data?.sim.monsoon ? .3 : .05 }).bindTooltip(`Flood-prone: ${z.name}${A.data?.sim.monsoon ? ' — WATERLOGGED (monsoon active)' : ''}`).addTo(m.over));
}

function drawHospitals(m, best = {}) {
  const ranked = {}; (A.rec?.ranked || []).forEach((r) => (ranked[r.hospitalId] = r.rank));
  for (const h of A.data.hospitals) {
    const txt = ranked[h.id] && A.tab === 'dispatch' ? ranked[h.id] : '';
    const icon = mkIcon(`${h.status}${ranked[h.id] === 1 ? ' best' : ''}`, txt);
    let mk = m.hospitals[h.id];
    const tip = `<b>${esc(h.name)}</b><br>${esc(h.area)} · ${esc(h.type)}<br>Feed: ${h.feed === 'none' ? 'none (assumed)' : h.feed} · ${h.status}`;
    if (!mk) { mk = m.hospitals[h.id] = L.marker([h.lat, h.lng], { icon }).addTo(m.map); mk.bindTooltip(tip); }
    else { mk.setIcon(icon); mk.setTooltipContent(tip); }
  }
}

// ---------- tabs / sim controls ----------
$('#tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b) showTab(b.dataset.tab); });
function showTab(t) {
  A.tab = t;
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + t));
  if (t === 'dispatch') { mkMap('map-dispatch'); setTimeout(() => { M['map-dispatch'].map.invalidateSize(); render(); }, 30); }
  if (t === 'crew') { mkMap('map-crew'); setTimeout(() => { M['map-crew'].map.invalidateSize(); render(); }, 30); }
  if (t === 'family') { mkMap('map-family'); setTimeout(() => { M['map-family'].map.invalidateSize(); pollTrack(); }, 30); }
  if (t === 'hospital') { A.cache.readinessFor = null; render(); }
  if (t === 'about') renderAbout();
  if (location.hash.startsWith('#track=')) history.replaceState(null, '', location.pathname);
}
$('#simHour').onchange = guard(async (e) => { await api('POST', '/sim', { hourOverride: e.target.value }); refreshRec(); });
$('#simSpeed').onchange = guard((e) => api('POST', '/sim', { speed: +e.target.value }));
$('#simMonsoon').onchange = guard(async (e) => { await api('POST', '/sim', { monsoon: e.target.checked }); refreshRec(); });
$('#simReset').onclick = guard(async () => { await api('POST', '/sim/reset'); A.rec = null; A.form.scene = null; A.queue = []; saveQueue(); Object.values(M).forEach((m) => m.routes.clearLayers()); drawSceneMarker(); toast('Demo data reset', 'ok'); renderRec(); await poll(); });
$('#ovHot').onchange = $('#ovFlood').onchange = drawOverlays;

// ---------- dispatch form ----------
function initDispatch() {
  const sel = $('#scenePreset');
  A.cfg.presets.forEach((p, i) => sel.insertAdjacentHTML('beforeend', `<option value="${i}">${esc(p.name)}</option>`));
  sel.onchange = () => { if (sel.value !== '') { const p = A.cfg.presets[+sel.value]; setScene(p.lat, p.lng, true); } };
  $('#typeChips').innerHTML = A.cfg.types.map((t) => `<button class="chip ${t.id === A.form.type ? 'on' : ''}" data-type="${t.id}">${esc(t.label)}</button>`).join('');
  $('#typeChips').onclick = (e) => { const b = e.target.closest('.chip'); if (!b) return; A.form.type = b.dataset.type; $$('#typeChips .chip').forEach((c) => c.classList.toggle('on', c === b)); renderPatientFields(); refreshRec(); };
  $('#sevSeg').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; A.form.severity = +b.dataset.sev; $$('#sevSeg button').forEach((c) => c.classList.toggle('on', c === b)); refreshRec(); };
  renderPatientFields();
  const { map } = mkMap('map-dispatch');
  map.on('click', (e) => { $('#scenePreset').value = ''; setScene(e.latlng.lat, e.latlng.lng, false); });
  drawOverlays();
}
const FIELD_DEFS = {
  ageBand: ['Age band', 'select', ['', '<1', '1-5', '6-17', '18-40', '41-60', '61-75', '75+']],
  sex: ['Sex', 'select', ['', 'M', 'F', 'O']],
  complaint: ['Presenting complaint', 'text', null, 'full'],
  onsetMin: ['Onset (min ago)', 'number'], ecg: ['ECG', 'select', ['', 'STEMI', 'No ST elevation', 'Not done']],
  hr: ['Heart rate', 'number'], bp: ['BP (sys/dia)', 'text'], spo2: ['SpO₂ %', 'number'], gcs: ['GCS (3–15)', 'number'], glucose: ['Glucose mg/dL', 'number'],
  mechanism: ['Mechanism', 'select', ['', 'Road traffic accident', 'Fall from height', 'Assault / penetrating', 'Train accident', 'Other']],
  gestWeeks: ['Gestation (weeks)', 'number'], bleeding: ['Bleeding', 'select', ['', 'None', 'Mild', 'Heavy']], burnPct: ['Burn % TBSA', 'number'],
};
function renderPatientFields() {
  const fields = A.cfg.prealertFields[A.form.type].filter((f) => f !== 'flags');
  $('#patientFields').innerHTML = fields.map((f) => {
    const [label, kind, opts, cls] = FIELD_DEFS[f];
    const v = esc(A.form.patient[f] ?? '');
    const input = kind === 'select' ? `<select data-f="${f}">${opts.map((o) => `<option ${o === A.form.patient[f] ? 'selected' : ''} value="${esc(o)}">${esc(o || '—')}</option>`).join('')}</select>` : `<input data-f="${f}" type="${kind}" value="${v}" ${f === 'bp' ? 'placeholder="120/80"' : ''} ${f === 'complaint' ? 'maxlength="60" placeholder="e.g. Chest pain radiating to left arm"' : ''}>`;
    return `<label class="${cls || ''}">${label}${input}</label>`;
  }).join('');
}
$('#patientFields').addEventListener('input', (e) => { const f = e.target.dataset.f; if (f) A.form.patient[f] = e.target.value; });

const SAMPLES = {
  cardiac: { ageBand: '41-60', sex: 'M', complaint: 'Chest pain radiating to left arm', onsetMin: 35, ecg: 'STEMI', hr: 104, bp: '96/60', spo2: 94 },
  stroke: { ageBand: '61-75', sex: 'F', complaint: 'Facial droop, slurred speech', onsetMin: 45, gcs: 13, bp: '184/102', glucose: 128 },
  trauma: { ageBand: '18-40', sex: 'M', complaint: 'Two-wheeler collision, head injury', mechanism: 'Road traffic accident', gcs: 9, hr: 118, bp: '90/58', spo2: 92 },
  obstetric: { ageBand: '18-40', complaint: 'Antepartum haemorrhage', gestWeeks: 34, bleeding: 'Heavy', hr: 112, bp: '98/62' },
  paediatric: { ageBand: '1-5', sex: 'F', complaint: 'Seizure, high fever', hr: 150, spo2: 93, gcs: 12 },
  burns: { ageBand: '18-40', sex: 'F', complaint: 'Kitchen fire burns', burnPct: 30, spo2: 95 },
  respiratory: { ageBand: '61-75', sex: 'M', complaint: 'Severe breathlessness', spo2: 84, hr: 122, bp: '110/70' },
};
$('#sampleBtn').onclick = () => { A.form.patient = { ...SAMPLES[A.form.type] }; renderPatientFields(); $('#patientBox').open = true; };
let sceneMk;
function drawSceneMarker() {
  const m = M['map-dispatch']; if (!m) return;
  if (sceneMk) { m.map.removeLayer(sceneMk); sceneMk = null; }
  if (A.form.scene) sceneMk = L.marker([A.form.scene.lat, A.form.scene.lng], { icon: L.divIcon({ className: '', html: '<div class="scene"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), zIndexOffset: 900 }).addTo(m.map).bindTooltip('Incident location');
}
function setScene(lat, lng, pan) {
  A.form.scene = { lat, lng }; drawSceneMarker();
  if (pan) M['map-dispatch'].map.setView([lat, lng], 12);
  refreshRec();
}

let recSeq = 0, recTimer;
async function refreshRec() {
  if (!A.form.scene) return;
  const seq = ++recSeq;
  try {
    const r = await api('POST', '/recommend', { ...A.form.scene, type: A.form.type, severity: A.form.severity });
    if (seq !== recSeq) return;
    A.rec = r; if (!r.ranked.find((x) => x.hospitalId === A.selRec)) A.selRec = r.ranked[0]?.hospitalId || null;
    renderRec(); drawPreview();
  } catch (e) { toast(e.message, 'bad'); }
}
setInterval(() => { if (A.tab === 'dispatch' && A.form.scene && !A.busy) refreshRec(); }, 10000); // keep readiness fresh while dispatcher decides

function feedLabel(r) {
  if (r.feed === 'none') return '<span class="pill warn">No live feed — assumed</span>';
  const age = r.dataAgeSec; const t = age < 90 ? `${age}s ago` : `${Math.round(age / 60)} min ago`;
  return `<span class="pill ${r.confidence >= .7 ? 'ok' : 'warn'}">${r.feed === 'live' ? 'Live' : 'Manual'} · ${t}${r.confidence < .7 ? ' · stale' : ''}</span>`;
}
function renderRec() {
  const el = $('#recBody'); const r = A.rec;
  if (!r) { el.innerHTML = '<div class="empty">Choose an incident location and emergency type to see ranked hospitals with live readiness, ETA and redirect risk.</div>'; return; }
  const c = r.context;
  const ctx = `<div class="ctx"><span class="pill ${c.period === 'Peak hour' ? 'warn' : ''}">${c.period} · ×${c.generalFactor.toFixed(2)} traffic</span>${c.monsoon ? '<span class="pill info">Monsoon active</span>' : ''}<span class="pill pri">${esc(A.cfg.types.find((t) => t.id === A.form.type).label)}</span></div>`;
  let html = ctx;
  if (r.fallback) html += `<div class="callout bad">${esc(r.fallback)}</div>`;
  if (r.insight) html += `<div class="insight">${esc(r.insight)}</div>`;
  html += r.ranked.slice(0, 6).map((x) => {
    const riskCls = x.redirectRisk > 45 ? 'bad' : x.redirectRisk > 20 ? 'warn' : '';
    const delays = x.delays.filter((d) => d.minutes >= 1).map((d) => `<b>+${Math.round(d.minutes)}m</b> ${esc(d.name)}`).slice(0, 3).join(' · ');
    return `<div class="rec ${x.rank === 1 ? 'best' : ''} ${A.selRec === x.hospitalId ? 'sel' : ''}" data-h="${x.hospitalId}">
      <div class="rec-h"><div class="rank">${x.rank}</div>
        <div><div class="rec-name">${esc(x.name)}</div><div class="rec-sub">${esc(x.area)} · ${esc(x.type)} · ${x.distanceKm} km</div></div>
        <div class="rec-eta"><div class="big">${mins(x.etaMin)}<small> min</small></div><div class="rec-sub">to definitive care ~${mins(x.expectedMin)}</div></div></div>
      <div class="meter ${riskCls}" title="Probability the hospital can treat on arrival"><i style="width:${Math.round(x.pReady * 100)}%"></i></div>
      <div class="kv"><span>${Math.round(x.pReady * 100)}% likely ready on arrival</span><span>redirect risk ${x.redirectRisk}%</span></div>
      <div class="reasons">${x.reasons.map((s) => `<span class="rs ${s.state}" title="${esc(s.detail)}">${esc(s.label)} · ${esc(s.detail)}</span>`).join('')}</div>
      ${delays ? `<div class="delays">${delays}</div>` : ''}
      <div class="row between">${feedLabel(x)}<button class="btn ${x.rank === 1 ? 'primary' : ''} sm" data-dispatch="${x.hospitalId}">${x.rank === 1 ? 'Dispatch here' : 'Dispatch here instead'}</button></div>
      ${x.verifyByPhone ? '<div class="callout warn">Readiness unverified — call the ED desk to confirm while en route (pre-alert is sent regardless).</div>' : ''}
    </div>`;
  }).join('');
  if (r.excluded.length) html += `<details><summary class="hint" style="cursor:pointer">${r.excluded.length} hospitals excluded</summary><ul class="hint">${r.excluded.map((e) => `<li>${esc(e.name)} — ${esc(e.why)}</li>`).join('')}</ul></details>`;
  html += `<p class="hint">${esc(r.advisory)}</p>`;
  setHTML(el, html);
}
$('#recBody').addEventListener('click', guard(async (e) => {
  const d = e.target.closest('[data-dispatch]');
  if (d) { e.stopPropagation(); return dispatch(d.dataset.dispatch); }
  const c = e.target.closest('.rec'); if (c) { A.selRec = c.dataset.h; renderRec(); drawPreview(); }
}));
function drawPreview() {
  const m = M['map-dispatch']; if (!m) return;
  m.routes.clearLayers();
  drawActiveRoutes(m);
  const sel = A.rec?.ranked.find((r) => r.hospitalId === A.selRec);
  if (sel && A.form.scene) {
    // route geometry is requested on demand from the incident route once dispatched; for preview draw a guide line
    const pts = previewPath(A.form.scene, sel);
    L.polyline(pts, { color: '#0f4c5c', weight: 4, opacity: .75, dashArray: '8 6' }).addTo(m.routes);
    m.map.fitBounds(L.latLngBounds(pts).pad(0.3));
  }
  drawHospitals(m);
}
function previewPath(a, b) { // same curve as the server estimator (visual only)
  const pts = []; const dLat = b.lat - a.lat, dLng = b.lng - a.lng; const n = 24;
  const straight = Math.hypot(dLat, dLng) * 111; const bulge = Math.min(0.12, 0.05 + straight / 200);
  const sign = (Math.round((a.lat + b.lng) * 1000) % 2 === 0) ? 1 : -1;
  for (let i = 0; i <= n; i++) { const t = i / n, off = Math.sin(Math.PI * t) * bulge * sign; pts.push([a.lat + dLat * t - dLng * off, a.lng + dLng * t + dLat * off]); }
  return pts;
}
const ambMk = {};
function drawActiveRoutes(m) {
  for (const i of A.data.incidents.filter((x) => ['en_route', 'arrived'].includes(x.status))) {
    L.polyline(i.route.points.map((p) => [p.lat, p.lng]), { color: i.warning ? '#b7791f' : '#2b6cb0', weight: 4, opacity: .85 }).addTo(m.routes);
  }
}
function updateAmbulances(m) {
  const live = new Set();
  for (const i of A.data.incidents.filter((x) => ['en_route', 'arrived'].includes(x.status))) {
    live.add(i.ambulance); const key = m.map._leaflet_id + i.ambulance;
    const icon = L.divIcon({ className: '', html: `<div class="amb">🚑 ${esc(i.ambulance)}</div>`, iconSize: null });
    if (!ambMk[key]) ambMk[key] = L.marker([i.position.lat, i.position.lng], { icon, zIndexOffset: 1000 }).addTo(m.map);
    else ambMk[key].setLatLng([i.position.lat, i.position.lng]);
  }
  for (const k of Object.keys(ambMk)) { if (k.startsWith(m.map._leaflet_id) && !live.has(k.slice(String(m.map._leaflet_id).length))) { m.map.removeLayer(ambMk[k]); delete ambMk[k]; } }
}

async function dispatch(hospitalId) {
  if (!A.form.scene) throw new Error('Pick an incident location first');
  A.busy = true;
  try {
    const inc = await api('POST', '/incidents', { ...A.form.scene, type: A.form.type, severity: A.form.severity, patient: A.form.patient, hospitalId });
    toast(`${inc.id} dispatched → ${inc.hospital.name}`, 'ok');
    A.rec = null; A.form.scene = null; A.selRec = null; A.form.patient = {}; renderPatientFields(); drawSceneMarker(); renderRec(); $('#scenePreset').value = '';
    await poll(); drawPreview();
    const m = M['map-dispatch']; m.map.fitBounds(L.latLngBounds(inc.route.points.map((p) => [p.lat, p.lng])).pad(.25));
  } finally { A.busy = false; }
}

// ---------- incident list (dispatch) ----------
const ALERT_PILL = { pending: ['warn', 'Pre-alert sent · awaiting ack'], acknowledged: ['info', 'Acknowledged'], accepted: ['ok', 'Team ready'], declined: ['bad', 'Declined'] };
function renderIncidents() {
  const list = A.data.incidents.filter((i) => i.status !== 'completed' || Date.now() - 0 >= 0).sort((a, b) => (a.status === 'completed') - (b.status === 'completed') || b.createdAt - a.createdAt);
  $('#activeCount').textContent = list.filter((i) => i.status !== 'completed').length;
  if (!list.length) return setHTML($('#incidentList'), '<div class="empty">No incidents yet.</div>');
  setHTML($('#incidentList'), list.map((i) => {
    const [ac, at] = ALERT_PILL[i.alert.status]; const done = i.status === 'completed';
    const stPill = done ? '<span class="pill">Closed</span>' : i.status === 'arrived' ? '<span class="pill ok">Arrived</span>' : '<span class="pill pri">En route</span>';
    return `<div class="inc ${i.warning ? 'warnb' : ''}">
      <div class="inc-h"><b>${i.id}</b> <span class="rec-sub">${esc(i.typeLabel)} · sev ${i.severity}</span>${stPill}</div>
      <div class="rec-sub" style="margin-top:4px">${esc(i.ambulance)} → <b style="color:var(--text)">${esc(i.hospital.name)}</b></div>
      ${done ? '' : `<div class="progress"><i style="width:${i.progress * 100}%"></i></div>
      <div class="kv"><span>ETA <b style="color:var(--text)">${mins(i.etaMin)} min</b></span><span class="pill ${ac}">${at}</span></div>`}
      ${i.warning ? `<div class="callout warn">${esc(i.warning.message)} ${i.warning.alternative ? `<br>Suggested: <b>${esc(i.warning.alternative.name)}</b> (${mins(i.warning.alternative.etaMin)} min). <button class="btn sm" data-redir="${i.id}" data-to="${i.warning.alternative.hospitalId}">Redirect</button>` : ''}</div>` : ''}
      <div class="row" style="margin-top:8px;flex-wrap:wrap">
        ${done ? '' : `<button class="btn sm" data-redirmodal="${i.id}">Redirect…</button>`}
        <button class="btn sm ghost" data-share="${i.trackToken}">Copy family link</button>
        <button class="btn sm ghost" data-focus="${i.id}">Show on map</button>
      </div>
      <details class="tlw" data-tl="${i.id}" ${A.openTl.has(i.id) ? 'open' : ''}><summary>Timeline (${i.timeline.length})</summary>
        <ul class="tl">${i.timeline.map((t) => `<li class="${t.kind}"><time>${fmtT(t.ts)}</time>${esc(t.text)}</li>`).join('')}</ul></details>
    </div>`;
  }).join(''));
}
$('#incidentList').addEventListener('toggle', (e) => { const d = e.target.closest('details[data-tl]'); if (d) d.open ? A.openTl.add(d.dataset.tl) : A.openTl.delete(d.dataset.tl); }, true);
$('#incidentList').addEventListener('click', guard(async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.redir) { await api('POST', `/incidents/${b.dataset.redir}/redirect`, { hospitalId: b.dataset.to, reason: 'dispatcher accepted readiness warning suggestion' }); toast('Redirected', 'ok'); await poll(); }
  if (b.dataset.share) { const url = `${location.origin}/#track=${b.dataset.share}`; try { await navigator.clipboard.writeText(url); toast('Family tracking link copied', 'ok'); } catch { prompt('Family tracking link', url); } }
  if (b.dataset.focus) { const i = A.data.incidents.find((x) => x.id === b.dataset.focus); M['map-dispatch'].map.fitBounds(L.latLngBounds(i.route.points.map((p) => [p.lat, p.lng])).pad(.3)); }
  if (b.dataset.redirmodal) openRedirect(b.dataset.redirmodal);
}));
async function openRedirect(id) {
  const i = A.data.incidents.find((x) => x.id === id);
  const rec = await api('POST', '/recommend', { ...i.position, type: i.type, severity: i.severity });
  const opts = rec.ranked.filter((r) => r.hospitalId !== i.hospital.id).slice(0, 5);
  modal(`<h2>Redirect ${i.id}</h2><p class="hint">Ranked from the ambulance's current position. Hospitals that already declined are excluded for auto-redirect only; you remain free to choose.</p>
    ${opts.map((r) => `<div class="rec"><div class="rec-h"><div class="rank">${r.rank}</div><div><div class="rec-name">${esc(r.name)}</div><div class="rec-sub">${esc(r.area)} · ETA ${mins(r.etaMin)} min · ${r.redirectRisk}% redirect risk</div></div>
    <button class="btn sm primary rec-eta" data-go="${r.hospitalId}">Redirect</button></div></div>`).join('') || '<div class="empty">No alternatives eligible.</div>'}
    <div class="row" style="justify-content:flex-end"><button class="btn" id="mClose">Cancel</button></div>`);
  $('#mClose').onclick = closeModal;
  $('#modalBox').onclick = guard(async (e) => { const g = e.target.closest('[data-go]'); if (!g) return; await api('POST', `/incidents/${id}/redirect`, { hospitalId: g.dataset.go, reason: 'dispatcher redirect' }); closeModal(); toast('Redirected', 'ok'); poll(); });
}

// ---------- hospital console ----------
const SPEC_LABEL = { cardiology: 'Cardiologist', neurology: 'Neurologist', neurosurgery: 'Neurosurgeon', traumaTeam: 'Trauma team', obstetrics: 'Obstetrician', paediatrics: 'Paediatrician', burnsUnit: 'Burns unit' };
const EQ_LABEL = { cathLab: 'Cath lab', ct: 'CT scanner' };
const CNT_LABEL = { icu: 'ICU beds free', nicu: 'NICU beds free', erBays: 'ER bays free', ventilators: 'Ventilators free' };
function renderHospital() {
  const sel = $('#hospSel');
  if (!sel.options.length) { A.data.hospitals.forEach((h) => sel.add(new Option(`${h.name} — ${h.area}`, h.id))); sel.onchange = () => { A.cache.readinessFor = null; render(); }; }
  const h = A.data.hospitals.find((x) => x.id === sel.value);
  const feedPill = { live: '<span class="pill ok">Live API feed</span>', manual: '<span class="pill warn">Manual reporting</span>', none: '<span class="pill">No feed — not reporting</span>' }[h.feed];
  const age = h.dataAgeSec == null ? '—' : h.dataAgeSec < 90 ? h.dataAgeSec + 's ago' : Math.round(h.dataAgeSec / 60) + ' min ago';
  setHTML($('#hospHeader'), `<div class="row" style="margin:10px 0 0;flex-wrap:wrap"><b style="font-size:16px">${esc(h.name)}</b> ${feedPill} <span class="pill">${esc(h.type)}</span> <span class="hint">Last update: ${age}</span></div>
    <div class="hh"><div class="stat"><span>Inbound now</span><b>${h.inbound}</b></div>${h.live ? Object.entries(CNT_LABEL).map(([k, l]) => `<div class="stat"><span>${l}</span><b>${Math.max(0, h.live.counts[k] - (h.holds[k] || 0))}${h.holds[k] ? `<small class="hint"> (${h.holds[k]} held)</small>` : ''}</b></div>`).join('') : '<div class="hint">No readiness data reported yet. The system assumes a neutral prior and flags this hospital as “verify by phone”.</div>'}</div>`);
  if (A.cache.readinessFor !== h.id) { A.cache.readinessFor = h.id; renderReadinessForm(h); }
  api('GET', `/hospitals/${h.id}/alerts`).then((al) => {
    setHTML($('#hospAlerts'), al.length ? al.map(alertCard).join('') : '<div class="empty">No incoming ambulances. Pre-alerts appear here the moment a unit is dispatched to this hospital.</div>');
  }).catch(() => {});
}
function alertCard(a) {
  const closed = a.status === 'completed'; const pl = a.payload;
  const labels = { ageBand: 'Age', sex: 'Sex', complaint: 'Complaint', onsetMin: 'Onset (min ago)', ecg: 'ECG', hr: 'HR', bp: 'BP', spo2: 'SpO₂', gcs: 'GCS', glucose: 'Glucose', mechanism: 'Mechanism', gestWeeks: 'Gestation (wk)', bleeding: 'Bleeding', burnPct: 'Burn %' };
  const cells = Object.entries(pl).map(([k, v]) => `<div><span>${labels[k] || k}</span><b>${esc(Array.isArray(v) ? v.join(', ') : v)}</b></div>`).join('') || '<div><span>Clinical data</span><b>Not provided</b></div>';
  const [ac, at] = ALERT_PILL[a.alert.status] || ['', a.alert.status];
  const act = !closed && a.status !== 'declined' && a.alert.status !== 'declined';
  return `<div class="alert ${a.severity === 3 ? 'crit' : ''} ${closed || a.alert.status === 'declined' ? 'done' : ''}">
    <div class="row between"><div><b>${esc(a.typeLabel)}</b> <span class="hint">· ${esc(a.patientRef)} · unit ${esc(a.ambulance)}</span></div>
      <div class="row"><span class="pill ${a.severity === 3 ? 'bad' : 'warn'}">${['', 'Stable', 'Serious', 'Critical'][a.severity]}</span><span class="pill ${ac}">${at}</span></div></div>
    <div class="row between" style="margin-top:8px"><div class="crew-eta" style="font-size:30px">${closed ? '—' : a.alert.status === 'declined' ? 'Declined' : mins(a.etaMin) + ' min'}</div><span class="hint">${a.status === 'arrived' ? 'Ambulance at your door' : a.status === 'completed' ? 'Handed over' : 'ETA, updated at T-10 / T-5 / T-2 min'}</span></div>
    <div class="payload">${cells}</div>
    ${act ? `<div class="hint">Prepare:</div><ul class="check">${a.prepare.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
    <div class="row" style="flex-wrap:wrap">${a.alert.status === 'pending' ? `<button class="btn sm" data-ack="${a.incidentId}">Acknowledge</button>` : ''}
      ${a.alert.status !== 'accepted' ? `<button class="btn sm ok" data-accept="${a.incidentId}">Confirm team ready</button>` : ''}
      <button class="btn sm danger" data-decline="${a.incidentId}">Cannot accept…</button></div>` : ''}
    <details class="tlw"><summary>Pre-alert updates (${a.alert.updates.length})</summary><ul class="tl">${a.alert.updates.map((u) => `<li><time>${fmtT(u.ts)}</time>${esc(u.note)} · ETA ${mins(u.etaMin)} min</li>`).join('')}</ul></details>
    <div class="hint" style="margin-top:6px">Shared under purpose limitation: only fields needed for this emergency type. No name, contact or address.</div></div>`;
}
$('#hospAlerts').addEventListener('click', guard(async (e) => {
  const b = e.target.closest('button'); if (!b) return; const hid = $('#hospSel').value;
  const act = b.dataset.ack ? ['ack', b.dataset.ack] : b.dataset.accept ? ['accept', b.dataset.accept] : b.dataset.decline ? ['decline', b.dataset.decline] : null;
  if (!act) return;
  if (act[0] !== 'decline') { await api('POST', `/hospitals/${hid}/alerts/${act[1]}`, { action: act[0] }); toast(act[0] === 'ack' ? 'Acknowledged' : 'Dispatch notified: team ready', 'ok'); return renderHospital(); }
  modal(`<h2>Cannot accept this patient</h2><p class="hint">The ambulance will be automatically re-routed to the next most suitable hospital from its current position. Please decline as early as possible — every minute counts.</p>
    <label class="field">Reason<select id="declReason"><option>No ICU bed available</option><option>No specialist on duty</option><option>Equipment down (CT / cath lab)</option><option>ER at capacity</option><option>Blood stock insufficient</option></select></label>
    <div class="row" style="justify-content:flex-end"><button class="btn" id="mClose">Cancel</button><button class="btn danger" id="mDecl">Decline &amp; re-route</button></div>`);
  $('#mClose').onclick = closeModal;
  $('#mDecl').onclick = guard(async () => { const reason = $('#declReason').value; closeModal(); await api('POST', `/hospitals/${hid}/alerts/${act[1]}`, { action: 'decline', reason }); toast('Declined — ambulance re-routed', 'ok'); poll(); });
}));
function renderReadinessForm(h) {
  const base = h.live || { counts: { icu: 0, nicu: 0, erBays: 0, ventilators: 0 }, specialists: {}, equipment: {}, bloodUnits: 0 };
  const row = (label, input) => `<div class="r"><span>${label}</span>${input}</div>`;
  $('#readinessForm').innerHTML = `<div class="rf">
    ${Object.entries(CNT_LABEL).filter(([k]) => h.capacity[k] > 0).map(([k, l]) => row(`${l} <span class="hint">(of ${h.capacity[k]})</span>`, `<input type="number" min="0" max="${h.capacity[k]}" data-c="${k}" value="${base.counts[k] ?? 0}">`)).join('')}
    ${row('Blood units in stock', `<input type="number" min="0" max="99" data-blood value="${base.bloodUnits}">`)}
    ${Object.entries(SPEC_LABEL).filter(([k]) => h.caps.includes(k)).map(([k, l]) => row(l + ' on duty', `<input type="checkbox" data-s="${k}" ${base.specialists[k] ? 'checked' : ''}>`)).join('')}
    ${Object.entries(EQ_LABEL).filter(([k]) => h.caps.includes(k)).map(([k, l]) => row(l + ' available', `<input type="checkbox" data-e="${k}" ${base.equipment[k] ? 'checked' : ''}>`)).join('')}
    <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn primary" id="saveReady">Publish update</button></div></div>`;
  $('#saveReady').onclick = guard(async () => {
    const counts = {}, specialists = {}, equipment = {};
    $$('#readinessForm [data-c]').forEach((i) => (counts[i.dataset.c] = +i.value));
    $$('#readinessForm [data-s]').forEach((i) => (specialists[i.dataset.s] = i.checked));
    $$('#readinessForm [data-e]').forEach((i) => (equipment[i.dataset.e] = i.checked));
    await api('POST', `/hospitals/${h.id}/readiness`, { counts, specialists, equipment, bloodUnits: +$('#readinessForm [data-blood]').value });
    toast('Readiness published — dispatchers see it immediately', 'ok'); A.cache.readinessFor = null; await poll();
  });
}

// ---------- crew ----------
function saveQueue() { localStorage.setItem('gh.queue', JSON.stringify(A.queue)); }
$('#offlineToggle').onchange = async (e) => {
  A.offline = e.target.checked;
  if (!A.offline) await flushQueue();
  renderCrew();
};
async function flushQueue() {
  while (A.queue.length) {
    const q = A.queue[0];
    try { await api('POST', q.path, q.body); A.queue.shift(); saveQueue(); toast('Queued update synced', 'ok'); }
    catch (e) { if (e.status && e.status < 500) { A.queue.shift(); saveQueue(); } else break; }
  }
  A.lastSync = Date.now(); await poll();
}
function renderCrew() {
  const sel = $('#crewSel'); const active = A.data.incidents.filter((i) => ['en_route', 'arrived'].includes(i.status));
  const prev = sel.value;
  const optsHtml = A.data.ambulances.map((a) => `<option value="${a.id}">${a.id} · ${esc(a.operator)}${a.incidentId ? ' · ' + a.incidentId : ''}</option>`).join('');
  if (sel._o !== optsHtml) { sel.innerHTML = optsHtml; sel._o = optsHtml; sel.value = prev || (active[0] ? active[0].ambulance : sel.options[0]?.value); sel.onchange = renderCrew; }
  const inc = A.offline && A.cache.crewInc && A.cache.crewInc.ambulance === sel.value ? A.cache.crewInc : active.find((i) => i.ambulance === sel.value);
  if (!A.offline) A.cache.crewInc = inc || null;
  const m = mkMap('map-crew');
  m.routes.clearLayers();
  $('#syncState').innerHTML = A.offline ? `<span class="pill bad">Offline</span> Showing last known assignment (synced ${fmtT(A.lastSync)}). ${A.queue.length} update(s) queued — they will send automatically when signal returns.` : `<span class="pill ok">Online</span> Synced ${fmtT(A.lastSync)}${A.queue.length ? ` · ${A.queue.length} queued` : ''}`;
  if (!inc) { setHTML($('#crewBody'), '<div class="empty">No active assignment for this unit. Create an incident from the Dispatch tab.</div>'); return; }
  const stale = A.offline ? '<span class="pill warn">Last known — may be out of date</span>' : '';
  const d = inc.route.delays.filter((x) => x.minutes >= 1).slice(0, 3);
  setHTML($('#crewBody'), `<div class="row between"><span class="pill pri">${esc(inc.typeLabel)} · sev ${inc.severity}</span>${stale}</div>
    <div class="hint" style="margin-top:12px">Destination (recommended by decision support — crew may override)</div>
    <div class="crew-dest">${esc(inc.hospital.name)}</div><div class="rec-sub">${esc(inc.hospital.area)} · ${inc.route.distanceKm} km</div>
    <div class="crew-eta" style="margin:10px 0">${A.offline ? '~' : ''}${mins(inc.etaMin)} <small class="hint">min to arrival</small></div>
    <div class="progress"><i style="width:${inc.progress * 100}%"></i></div>
    ${d.length ? `<div class="delays">Route delays: ${d.map((x) => `<b>+${Math.round(x.minutes)}m</b> ${esc(x.name)}`).join(' · ')}</div>` : ''}
    <div class="kv"><span>Pre-alert</span><span class="pill ${ALERT_PILL[inc.alert.status][0]}">${ALERT_PILL[inc.alert.status][1]}</span></div>
    ${inc.warning ? `<div class="callout warn">${esc(inc.warning.message)}</div>` : ''}
    ${inc.alert.status === 'declined' ? '<div class="callout bad">Hospital declined — new destination assigned.</div>' : ''}
    <div class="crew-actions"><button class="btn" data-crew="arrived" ${inc.status === 'arrived' ? 'disabled' : ''}>Arrived at hospital</button><button class="btn ok" data-crew="handover">Handover complete</button></div>
    <p class="hint">Recommendations never block or delay the ambulance. Follow clinical judgement and control-room instructions.</p>`);
  if (inc) {
    const pts = inc.route.points.map((p) => [p.lat, p.lng]);
    L.polyline(pts, { color: '#2b6cb0', weight: 4 }).addTo(m.routes);
    L.marker([inc.hospital.lat, inc.hospital.lng], { icon: mkIcon('ready', 'H') }).addTo(m.routes);
    L.marker([inc.position.lat, inc.position.lng], { icon: L.divIcon({ className: '', html: `<div class="amb">🚑 ${esc(inc.ambulance)}</div>` }) }).addTo(m.routes);
    if (!m._fit || m._fit !== inc.id + inc.hospital.id) { m._fit = inc.id + inc.hospital.id; m.map.fitBounds(L.latLngBounds(pts).pad(.3)); }
  }
}
$('#crewBody').addEventListener('click', guard(async (e) => {
  const b = e.target.closest('[data-crew]'); if (!b) return;
  const inc = A.cache.crewInc; if (!inc) return;
  const req = { path: `/incidents/${inc.id}/status`, body: { status: b.dataset.crew } };
  if (A.offline) { A.queue.push(req); saveQueue(); toast('No signal — update queued', ''); return renderCrew(); }
  await api('POST', req.path, req.body); await poll(); toast(b.dataset.crew === 'arrived' ? 'Marked arrived' : 'Handover recorded', 'ok');
}));

// ---------- family ----------
$('#trackForm').onsubmit = (e) => { e.preventDefault(); A.track = $('#trackCode').value.trim(); pollTrack(); };
async function pollTrack() {
  if (!A.track || A.tab !== 'family') return;
  const body = $('#trackBody'); const m = mkMap('map-family');
  try {
    const t = await api('GET', `/track/${encodeURIComponent(A.track)}`);
    const stage = t.status === 'completed' ? 3 : t.status === 'arrived' ? 2 : 1;
    body.innerHTML = `<div style="margin-top:14px"><div class="hint">Patient reference ${esc(t.ref)}</div><div class="crew-dest">${esc(t.hospital.name)}</div><div class="rec-sub">${esc(t.hospital.area)}</div>
      <div class="crew-eta" style="margin:8px 0">${stage === 1 ? mins(t.etaMin) + ' <small class="hint">min — expected arrival ' + fmtT(Date.now() + t.etaMin * 60000 / (A.data?.sim.speed || 1)) + '</small>' : stage === 2 ? 'Arrived' : 'Handed over'}</div>
      <div class="steps"><div class="step done">Ambulance dispatched</div><div class="step ${stage >= 1 ? 'done' : ''}">On the way</div><div class="step ${stage >= 2 ? 'done' : ''}">Arrived</div><div class="step ${stage >= 3 ? 'done' : ''}">Handed to care team</div></div>
      ${t.changes ? '<div class="callout warn">The destination was changed to reach the most suitable hospital quickly.</div>' : ''}
      <p class="hint">Updated ${fmtT(t.updatedAt)}. Clinical details are shared only with the treating team.</p></div>`;
    m.routes.clearLayers();
    L.marker([t.hospital.lat, t.hospital.lng], { icon: mkIcon('ready', 'H') }).addTo(m.routes);
    L.marker([t.position.lat, t.position.lng], { icon: L.divIcon({ className: '', html: '<div class="amb">🚑</div>' }) }).addTo(m.routes);
    if (!m._f || m._f !== t.hospital.name) { m._f = t.hospital.name; m.map.fitBounds(L.latLngBounds([[t.hospital.lat, t.hospital.lng], [t.position.lat, t.position.lng]]).pad(.4)); }
  } catch (e) { body.innerHTML = `<div class="callout bad" style="margin-top:14px">${esc(e.message)}</div>`; }
}
setInterval(pollTrack, 2500);

// ---------- about ----------
async function renderAbout() {
  $('#aboutBody').innerHTML = `
  <div class="card"><h2>How the hospital is chosen — ready, not merely nearest</h2>
    <p>For every candidate hospital the engine estimates the probability that it can <b>start definitive treatment on arrival</b>, then ranks by the expected time to definitive care:</p>
    <div class="formula">expected = ETA + (1 − P<sub>ready</sub>) × ${A.cfg.redirectPenaltyMin} min redirect penalty</div>
    <div class="cols">
      <div><h3>1 · Clinical fit</h3><p>Each emergency type needs a set of resources (e.g. cardiac → cardiologist on duty, cath lab, CCU/ICU bed, ER bay). Hospitals that never offer a required capability are excluded outright and the reason is shown.</p></div>
      <div><h3>2 · Live readiness</h3><p>Beds, ventilators, blood, specialists and equipment from the hospital feed, minus beds already <b>held</b> for inbound ambulances — so two crews are never promised the last ICU bed.</p></div>
      <div><h3>3 · Data confidence</h3><p>Live feeds decay with age (τ=10 min), manual reports slower (τ=60 min). Stale or missing data is blended with a neutral prior and the hospital is flagged <i>verify by phone</i> — never silently trusted or ignored.</p></div>
      <div><h3>4 · Mumbai-aware ETA</h3><p>Hour-of-day congestion × corridor hot-spots (WEH, EEH, LBS Marg, JVLR, Sion–Panvel) and monsoon waterlogging at Hindmata, Kurla, Milan Subway etc. add minutes and detours. An OSRM server can be plugged in via <code>OSRM_URL</code>.</p></div>
    </div></div>
  <div class="card"><h2>Pre-alert, re-routing &amp; resilience</h2>
    <div class="cols">
      <div><h3>Pre-alert</h3><p>Sent at dispatch; ETA updates at T-10, T-5 and T-2 min and on every re-route. Contains only the minimum clinical fields for that emergency type plus a prepare-checklist.</p></div>
      <div><h3>No capacity on arrival</h3><p>A hospital can decline at any time; the ambulance is auto-redirected from its <i>current position</i> to the next best hospital. Falling readiness on approach (T-5 re-check, or hospital updates) raises a warning with a suggested alternative.</p></div>
      <div><h3>Connectivity loss</h3><p>The crew view caches the last assignment and queues status updates locally (try “Simulate tunnel”), syncing on reconnect. The app never blocks driving.</p></div>
      <div><h3>Privacy (DPDP Act 2023)</h3><p>No names, phone numbers or addresses are collected. Allow-listed, validated fields per emergency type; hospitals see only their own alerts; families see destination + ETA only; closed incidents are purged after a retention window; actions are audit-logged.</p></div>
    </div></div>
  <div class="card"><h2>Data provenance</h2>
    <table><thead><tr><th>Data</th><th>Status in prototype</th><th>Production source</th></tr></thead><tbody>
    <tr><td>Hospital names, areas, coordinates, ownership</td><td><span class="pill ok">Real (approximate)</span></td><td>BMC/MCGM open data, OpenStreetMap</td></tr>
    <tr><td>Beds, ventilators, blood, specialist roster, equipment</td><td><span class="pill warn">Simulated</span></td><td>Hospital HMIS / bed-management APIs (documented schema), manual console fallback</td></tr>
    <tr><td>Hospital capability profiles</td><td><span class="pill warn">Simulated</span></td><td>State/BMC empanelment registers, hospital self-declaration</td></tr>
    <tr><td>Road routing</td><td><span class="pill warn">Heuristic estimator</span> (OSRM-ready)</td><td>OSRM / GraphHopper on OSM Mumbai extract</td></tr>
    <tr><td>Traffic &amp; waterlogging</td><td><span class="pill warn">Simulated model</span></td><td>Mumbai Traffic Police / map-provider feeds, BMC flood alerts</td></tr>
    <tr><td>Ambulance fleet &amp; positions</td><td><span class="pill warn">Simulated</span></td><td>108 / private operator GPS (CAD integration)</td></tr></tbody></table></div>
  <div class="card"><h2>Scalability &amp; safety</h2>
    <p><b>Other cities:</b> matching logic is data-driven — add a city file (hospitals, hotspots, flood zones, fleet) with no change to the engine.</p>
    <p><b>Safety:</b> outputs are decision support. The crew can proceed to any hospital at any time; no step requires acknowledgement before the ambulance moves.</p>
    <p><b>SDGs:</b> 3 Good health · 9 Industry &amp; innovation · 11 Sustainable cities · 17 Partnerships (108, BMC, private hospitals, Traffic Police).</p></div>`;
}

// ---------- main loop ----------
function renderSim() {
  const s = A.data.sim;
  const d = new Date(s.clockMs);
  const hh = Math.floor(s.hour), mm = Math.floor((s.hour - hh) * 60);
  $('#simClock').textContent = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')} IST`;
  const p = $('#simPeriod'); p.textContent = s.period; p.className = 'pill ' + (s.period === 'Peak hour' ? 'warn' : '');
  if (document.activeElement !== $('#simSpeed')) $('#simSpeed').value = s.speed;
  if (document.activeElement !== $('#simHour')) $('#simHour').value = s.hourOverride == null ? 'auto' : String(s.hourOverride);
  $('#simMonsoon').checked = s.monsoon; void d;
}
function render() {
  if (!A.data) return;
  renderSim();
  if (A.tab === 'dispatch') {
    const m = M['map-dispatch'];
    if (m) { m.routes.clearLayers(); drawActiveRoutes(m); const sel = A.rec?.ranked.find((r) => r.hospitalId === A.selRec); if (sel && A.form.scene) L.polyline(previewPath(A.form.scene, sel), { color: '#0f4c5c', weight: 4, opacity: .75, dashArray: '8 6' }).addTo(m.routes); drawHospitals(m); updateAmbulances(m); drawOverlays._m !== A.data.sim.monsoon && (drawOverlays._m = A.data.sim.monsoon, drawOverlays()); }
    renderIncidents();
  }
  if (A.tab === 'hospital') renderHospital();
  if (A.tab === 'crew') renderCrew();
}
let polling = false;
async function poll() {
  if (polling) return; polling = true;
  try { A.data = await api('GET', '/state'); if (!A.offline) A.lastSync = Date.now(); render(); } catch { /* transient */ } finally { polling = false; }
}
async function init() {
  A.cfg = await api('GET', '/config');
  initDispatch(); renderRec();
  await poll();
  setInterval(() => { if (!A.offline) poll(); }, 1500);
  if (location.hash.startsWith('#track=')) { A.track = location.hash.slice(7); $('#trackCode').value = A.track; showTab('family'); history.replaceState(null, '', location.pathname + '#track=' + A.track); }
  else showTab('dispatch');
}
init().catch((e) => toast('Failed to load: ' + e.message, 'bad'));
