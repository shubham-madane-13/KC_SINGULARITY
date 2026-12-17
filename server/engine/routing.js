'use strict';
const { haversine, curve } = require('./geo');
const T = require('./traffic');

const cache = new Map();

function sampleDelays(points, distKm, freeMin, hour, monsoon) {
  const base = T.generalFactor(hour);
  const n = points.length;
  let minutes = 0;
  const hotHits = new Map();
  const floodHits = new Map();
  const segFree = freeMin / (n - 1);
  for (let i = 0; i < n - 1; i++) {
    const mid = { lat: (points[i].lat + points[i + 1].lat) / 2, lng: (points[i].lng + points[i + 1].lng) / 2 };
    let f = base;
    for (const h of T.HOTSPOTS) {
      if (haversine(mid, h) <= h.r) {
        f = 1 + (base - 1) * h.sens;
        hotHits.set(h.name, (hotHits.get(h.name) || 0) + segFree * (f - 1));
        break;
      }
    }
    // monsoon also slows the whole network a little
    if (monsoon) f *= 1.15;
    minutes += segFree * f;
    if (monsoon) {
      for (const z of T.FLOOD_ZONES) {
        if (haversine(mid, z) <= z.r) floodHits.set(z.name, z);
      }
    }
  }
  const delays = [];
  const generalDelay = freeMin * (base - 1);
  if (base > 1.15) delays.push({ kind: 'traffic', name: `${T.periodLabel(hour)} congestion`, minutes: round1(generalDelay) });
  for (const [name, m] of hotHits) if (m > 0.5) delays.push({ kind: 'hotspot', name, minutes: round1(m) });
  for (const [name, z] of floodHits) {
    minutes += z.detourMin;
    delays.push({ kind: 'flood', name: `Waterlogging: ${name} (detour)`, minutes: z.detourMin });
  }
  if (monsoon) delays.push({ kind: 'weather', name: 'Monsoon slowdown (+15%)', minutes: round1(freeMin * 0.15) });
  return { minutes, delays };
}

const round1 = (x) => Math.round(x * 10) / 10;

async function osrmBase(a, b) {
  const url = process.env.OSRM_URL;
  if (!url) return null;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 2500);
    const r = await fetch(
      `${url}/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=simplified&geometries=geojson`,
      { signal: ctl.signal },
    );
    clearTimeout(t);
    const j = await r.json();
    const route = j.routes && j.routes[0];
    if (!route) return null;
    return {
      distanceKm: route.distance / 1000,
      freeMin: (route.duration / 60) * 0.85, // ambulance siren factor
      points: route.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })),
    };
  } catch {
    return null; // graceful fallback to the estimator
  }
}

/** Route estimate from a to b at a given hour/monsoon state. */
async function route(a, b, { hour, monsoon }) {
  const key = [a.lat.toFixed(3), a.lng.toFixed(3), b.lat.toFixed(3), b.lng.toFixed(3), Math.floor(hour), monsoon ? 1 : 0].join('|');
  if (cache.has(key)) return cache.get(key);
  let base = await osrmBase(a, b);
  let source = 'osrm';
  if (!base) {
    const straight = haversine(a, b);
    const distanceKm = Math.max(0.3, straight * T.CIRCUITY);
    base = {
      distanceKm,
      freeMin: (distanceKm / T.FREE_FLOW_KMH) * 60,
      points: curve(a, b, Math.min(0.12, 0.05 + straight / 200)),
    };
    source = 'estimate';
  }
  const { minutes, delays } = sampleDelays(base.points, base.distanceKm, base.freeMin, hour, monsoon);
  const out = {
    source,
    distanceKm: round1(base.distanceKm),
    freeFlowMin: round1(base.freeMin),
    durationMin: round1(Math.max(1, minutes)),
    delays,
    points: base.points,
  };
  if (cache.size > 2000) cache.clear();
  cache.set(key, out);
  return out;
}

module.exports = { route };
