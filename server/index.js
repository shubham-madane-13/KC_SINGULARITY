'use strict';
const path = require('path');
const express = require('express');
const api = require('./routes');
const state = require('./engine/state');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'geolocation=(self)',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https://*.tile.openstreetmap.org; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'",
    });
    next();
  });
  app.use(express.json({ limit: '20kb' }));
  // tiny in-memory rate limiter (per IP, per minute)
  const hits = new Map();
  app.use('/api', (req, res, next) => {
    const k = req.ip; const now = Date.now();
    const e = hits.get(k) || { n: 0, t: now };
    if (now - e.t > 60000) { e.n = 0; e.t = now; }
    e.n++; hits.set(k, e);
    if (hits.size > 5000) hits.clear();
    if (e.n > (Number(process.env.RATE_LIMIT) || 600)) return res.status(429).json({ error: 'Too many requests' });
    next();
  });
  app.get('/healthz', (req, res) => res.json({ ok: true, uptime: process.uptime() }));
  app.use('/api', api);
  app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
    if (status === 500) console.error(err);
    res.status(status).json({ error: status === 500 ? 'Internal error' : err.message });
  });
  return app;
}

if (require.main === module) {
  const port = process.env.PORT || 3000;
  let last = Date.now();
  setInterval(() => { const n = Date.now(); state.tick((n - last) / 1000); last = n; }, 1000).unref?.();
  createApp().listen(port, () => console.log(`Golden-Hour Routing listening on :${port}`));
}
module.exports = { createApp };
