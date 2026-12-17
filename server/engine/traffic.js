'use strict';
/**
 * Mumbai traffic & monsoon model (heuristic, documented in README).
 * Hour-of-day slowdown x corridor hotspots + monsoon waterlogging zones.
 * Replace/augment with live feeds (Google/TomTom/Mumbai Traffic Police) in production.
 */
const FREE_FLOW_KMH = 40; // ambulance with siren, free-flow urban
const CIRCUITY = 1.32; // road distance / straight-line distance

// General city slowdown multiplier by hour (IST). 1.0 = free flow.
const HOURLY = [
  0.9, 0.9, 0.9, 0.9, 0.95, 1.0, 1.15, 1.45, 1.85, 1.95, 1.65, 1.4,
  1.35, 1.35, 1.35, 1.45, 1.65, 1.95, 2.15, 2.05, 1.7, 1.4, 1.15, 1.0,
];

// Corridor hotspots: sens = how strongly general congestion is amplified there.
const HOTSPOTS = [
  { name: 'Western Express Hwy (Andheri–Jogeshwari)', lat: 19.1180, lng: 72.8530, r: 2.2, sens: 1.5 },
  { name: 'Western Express Hwy (Borivali–Dahisar)', lat: 19.2300, lng: 72.8650, r: 2.0, sens: 1.3 },
  { name: 'JVLR / Powai', lat: 19.1250, lng: 72.8950, r: 2.2, sens: 1.5 },
  { name: 'LBS Marg (Kurla–Ghatkopar)', lat: 19.0780, lng: 72.8900, r: 2.4, sens: 1.6 },
  { name: 'Sion Circle / Sion–Panvel corridor', lat: 19.0420, lng: 72.8640, r: 1.5, sens: 1.5 },
  { name: 'Eastern Express Hwy (Mulund–Thane)', lat: 19.1800, lng: 72.9650, r: 3.0, sens: 1.4 },
  { name: 'Dadar TT / Parel', lat: 19.0160, lng: 72.8450, r: 1.4, sens: 1.4 },
  { name: 'Vashi Bridge / Mankhurd', lat: 19.0650, lng: 72.9950, r: 2.2, sens: 1.4 },
];

// Low-lying areas that flood in heavy monsoon; routes through them get detour penalties.
const FLOOD_ZONES = [
  { name: 'Hindmata', lat: 19.0066, lng: 72.8447, r: 0.9, detourMin: 9 },
  { name: 'Kurla (LBS / Kurla stn)', lat: 19.0728, lng: 72.8826, r: 1.1, detourMin: 10 },
  { name: 'Milan Subway (Santacruz)', lat: 19.0790, lng: 72.8420, r: 0.7, detourMin: 7 },
  { name: 'Andheri Subway', lat: 19.1185, lng: 72.8465, r: 0.7, detourMin: 7 },
  { name: 'Sion (Gandhi Market)', lat: 19.0390, lng: 72.8620, r: 0.8, detourMin: 8 },
  { name: 'Chembur–Mankhurd low-lying', lat: 19.0500, lng: 72.9250, r: 1.2, detourMin: 8 },
];

function generalFactor(hour) {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  return HOURLY[h];
}

function periodLabel(hour) {
  const h = Math.floor(hour);
  if ((h >= 8 && h < 11) || (h >= 17 && h < 21)) return 'Peak hour';
  if (h >= 23 || h < 5) return 'Night';
  return 'Off-peak';
}

module.exports = {
  FREE_FLOW_KMH, CIRCUITY, HOURLY, HOTSPOTS, FLOOD_ZONES, generalFactor, periodLabel,
};
