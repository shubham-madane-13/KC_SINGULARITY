'use strict';
const R = 6371;
const rad = (d) => (d * Math.PI) / 180;

function haversine(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Polyline of n+1 points between a and b with a gentle sideways bulge (stand-in for road geometry). */
function curve(a, b, bulge = 0.1, n = 24) {
  const pts = [];
  const dLat = b.lat - a.lat;
  const dLng = b.lng - a.lng;
  const sign = (Math.round((a.lat + b.lng) * 1000) % 2 === 0) ? 1 : -1;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const off = Math.sin(Math.PI * t) * bulge * sign;
    pts.push({
      lat: a.lat + dLat * t + -dLng * off,
      lng: a.lng + dLng * t + dLat * off,
    });
  }
  return pts;
}

/** Position at fraction f (0..1) of a polyline, by cumulative length. */
function along(points, f) {
  if (!points.length) return null;
  if (f <= 0) return points[0];
  if (f >= 1) return points[points.length - 1];
  const seg = [];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const d = haversine(points[i - 1], points[i]);
    seg.push(d);
    total += d;
  }
  let target = f * total;
  for (let i = 0; i < seg.length; i++) {
    if (target <= seg[i]) {
      const t = seg[i] === 0 ? 0 : target / seg[i];
      return {
        lat: points[i].lat + (points[i + 1].lat - points[i].lat) * t,
        lng: points[i].lng + (points[i + 1].lng - points[i].lng) * t,
      };
    }
    target -= seg[i];
  }
  return points[points.length - 1];
}

/** Sub-polyline from fraction f to the end (used for re-routing display). */
function tailFrom(points, f) {
  const p = along(points, f);
  const seg = [];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const d = haversine(points[i - 1], points[i]);
    seg.push(d);
    total += d;
  }
  let acc = 0;
  const out = [p];
  for (let i = 0; i < seg.length; i++) {
    acc += seg[i];
    if (acc / total > f) out.push(points[i + 1]);
  }
  return out;
}

module.exports = { haversine, curve, along, tailFrom };
