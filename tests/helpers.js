'use strict';
const fs = require('fs'), path = require('path'), root = path.join(__dirname, '..');
const Weather = require('../src/weather.js');
/* Made-up weather in NASA POWER's own JSON layout, for tests only: clear sky times a daily random factor. */
function fakeNasa(lat, lon, year, seed = 1, scale = 1) {
  let s = seed * 7919 + year; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const P = { ALLSKY_SFC_SW_DWN: {}, ALLSKY_SFC_SW_DIFF: {}, ALLSKY_SFC_SW_DNI: {}, T2M: {}, WS10M: {} }, yf = 1 + 0.06 * (rnd() - 0.5);
  for (let t = Date.UTC(year, 0, 1), k = 1, day = -1; t < Date.UTC(year + 1, 0, 1); t += 3600e3) {
    const d = new Date(t), key = `${year}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}${String(d.getUTCHours()).padStart(2, '0')}`;
    const dy = Math.floor((t / 3600e3 + lon / 15) / 24); if (dy !== day) { day = dy; k = Math.min(1, 0.45 + 0.75 * rnd()); }
    const { cosz, ext } = Weather.sun(t + 1800e3, lat, lon), c = Math.max(0, cosz), cs = c > 0 ? ext * c * 0.78 * Math.exp(-0.06 / Math.max(c, 0.05)) : 0;
    const g = cs * k * yf * scale, dh = c > 0 ? g * Weather.erbs(Math.min(1, g / (ext * c))) : 0;
    P.ALLSKY_SFC_SW_DWN[key] = +g.toFixed(2); P.ALLSKY_SFC_SW_DIFF[key] = +dh.toFixed(2); P.ALLSKY_SFC_SW_DNI[key] = c > 0.05 ? +((g - dh) / c).toFixed(2) : 0;
    P.T2M[key] = +(27 + 5 * Math.sin((d.getUTCHours() + lon / 15 - 9) / 24 * 2 * Math.PI)).toFixed(2); P.WS10M[key] = +(2 + 2 * rnd()).toFixed(2);
  }
  return { type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat, 36] }, properties: { parameter: P }, header: { time_standard: 'UTC', fill_value: -999 } };
}
const nasaFetcher = (opt = {}) => async u => {
  const q = new URL(u).searchParams, y = +q.get('start').slice(0, 4);
  if (opt.fail && opt.fail(y)) return { ok: false, status: opt.status || 404, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => fakeNasa(+q.get('latitude'), +q.get('longitude'), y, opt.seed) };
};
async function engine() { const Sam = require('../src/sam.js'); await Sam.init(require('../engine/sam_pv.js'), fs.readFileSync(path.join(root, 'engine/sam_pv.wasm'))); return Sam; }
/* The embedded example as a parsed file. */
module.exports = { fakeNasa, nasaFetcher, engine, root };
