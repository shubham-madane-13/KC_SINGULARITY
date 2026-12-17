'use strict';
/**
 * Hospital master data.
 *  REAL:      names, approximate locations (OpenStreetMap / BMC public listings), ownership type.
 *  SIMULATED: capability profiles, bed counts, specialist rosters and feed type — documented
 *             in docs/DATA_SCHEMA.md. Replace with BMC/MCGM + hospital HMIS integrations.
 * feed: 'live' (pushed by hospital API), 'manual' (staff console, ages), 'none' (no feed -> prior).
 */
const ALL = ['cardiology', 'cathLab', 'neurology', 'ct', 'neurosurgery', 'traumaTeam', 'obstetrics', 'nicu', 'paediatrics', 'burnsUnit'];
const without = (...k) => ALL.filter((x) => !k.includes(x));

const HOSPITALS = [
  { id: 'kem', name: 'KEM Hospital', area: 'Parel', type: 'BMC', lat: 19.0021, lng: 72.8412, feed: 'live', caps: ALL, icu: 22, nicu: 10, er: 12, vent: 18 },
  { id: 'sion', name: 'LTMG (Sion) Hospital', area: 'Sion', type: 'BMC', lat: 19.0365, lng: 72.86, feed: 'live', caps: ALL, icu: 18, nicu: 8, er: 10, vent: 14 },
  { id: 'nair', name: 'Nair Hospital', area: 'Mumbai Central', type: 'BMC', lat: 18.9672, lng: 72.8195, feed: 'manual', caps: without('neurosurgery', 'burnsUnit'), icu: 12, nicu: 6, er: 8, vent: 9 },
  { id: 'jj', name: 'Sir J.J. Hospital', area: 'Byculla', type: 'Govt', lat: 18.9633, lng: 72.834, feed: 'manual', caps: ALL, icu: 20, nicu: 8, er: 14, vent: 16 },
  { id: 'stgeorge', name: "St. George's Hospital", area: 'CSMT', type: 'Govt', lat: 18.94, lng: 72.835, feed: 'none', caps: ['cardiology', 'ct', 'traumaTeam', 'obstetrics'], icu: 8, nicu: 0, er: 6, vent: 6 },
  { id: 'cooper', name: 'H.B.T. Medical College & Dr R.N. Cooper Hospital', area: 'Vile Parle', type: 'BMC', lat: 19.104, lng: 72.837, feed: 'manual', caps: ['cardiology', 'ct', 'traumaTeam', 'obstetrics', 'nicu', 'paediatrics'], icu: 10, nicu: 6, er: 8, vent: 8 },
  { id: 'rajawadi', name: 'Rajawadi Hospital', area: 'Ghatkopar', type: 'BMC', lat: 19.083, lng: 72.909, feed: 'none', caps: ['cardiology', 'ct', 'traumaTeam', 'obstetrics', 'nicu', 'paediatrics'], icu: 8, nicu: 4, er: 6, vent: 6 },
  { id: 'bhagwati', name: 'Bhagwati Hospital', area: 'Borivali', type: 'BMC', lat: 19.229, lng: 72.856, feed: 'manual', caps: ['cardiology', 'ct', 'obstetrics', 'paediatrics', 'nicu'], icu: 8, nicu: 4, er: 6, vent: 6 },
  { id: 'lilavati', name: 'Lilavati Hospital', area: 'Bandra West', type: 'Private', lat: 19.051, lng: 72.829, feed: 'live', caps: without('burnsUnit'), icu: 16, nicu: 8, er: 8, vent: 12 },
  { id: 'kokilaben', name: 'Kokilaben Dhirubhai Ambani Hospital', area: 'Andheri West', type: 'Private', lat: 19.131, lng: 72.825, feed: 'live', caps: ALL, icu: 24, nicu: 12, er: 10, vent: 20 },
  { id: 'hinduja', name: 'P.D. Hinduja Hospital', area: 'Mahim', type: 'Private', lat: 19.033, lng: 72.8386, feed: 'live', caps: without('burnsUnit'), icu: 16, nicu: 8, er: 8, vent: 12 },
  { id: 'nanavati', name: 'Nanavati Max Hospital', area: 'Vile Parle West', type: 'Private', lat: 19.099, lng: 72.843, feed: 'live', caps: without('burnsUnit'), icu: 14, nicu: 8, er: 8, vent: 10 },
  { id: 'fortismulund', name: 'Fortis Hospital Mulund', area: 'Mulund', type: 'Private', lat: 19.162, lng: 72.956, feed: 'live', caps: without('burnsUnit'), icu: 14, nicu: 8, er: 8, vent: 10 },
  { id: 'jupiter', name: 'Jupiter Hospital', area: 'Thane (EEH)', type: 'Private', lat: 19.201, lng: 72.977, feed: 'manual', caps: without('burnsUnit'), icu: 14, nicu: 8, er: 8, vent: 10 },
  { id: 'apollo', name: 'Apollo Hospitals Navi Mumbai', area: 'CBD Belapur', type: 'Private', lat: 19.015, lng: 73.037, feed: 'live', caps: without('burnsUnit'), icu: 16, nicu: 8, er: 8, vent: 12 },
  { id: 'fortisvashi', name: 'Fortis Hiranandani Vashi', area: 'Vashi', type: 'Private', lat: 19.077, lng: 72.999, feed: 'none', caps: without('burnsUnit', 'neurosurgery'), icu: 12, nicu: 6, er: 6, vent: 8 },
  { id: 'breach', name: 'Breach Candy Hospital', area: 'Breach Candy', type: 'Private', lat: 18.972, lng: 72.805, feed: 'none', caps: ['cardiology', 'cathLab', 'ct', 'neurology', 'obstetrics', 'nicu'], icu: 10, nicu: 5, er: 5, vent: 7 },
];

const SPECIALISTS = ['cardiology', 'neurology', 'neurosurgery', 'traumaTeam', 'obstetrics', 'paediatrics', 'burnsUnit'];
const EQUIPMENT = ['cathLab', 'ct'];

module.exports = { HOSPITALS, SPECIALISTS, EQUIPMENT };
