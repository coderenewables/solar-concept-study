/* Weather: read a file or NASA POWER, put every value at the middle of its interval in UTC, check the
   clock against the sun, and cut the record into whole years SAM can run. */
const Weather = (() => {
  'use strict';
  const H = 3600e3, DAY = 24 * H, D2R = Math.PI / 180;
  const CUM = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334], MLEN = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const MAX_MISSING = 0.03;        // a year with more missing steps than this is left out
  const BEAM_CAP = 1100;           // W/m2, highest beam a split may imply
  const LOW_SUN = 0.05;            // cos(zenith) below which all light counts as diffuse
  const CLOCK_TOLERANCE_MIN = 20;  // clock against sun, in minutes
  const DEFAULT_WIND = 2;          // m/s at 10 m, when a file has no wind
  const clean = s => String(s == null ? '' : s).trim().replace(/^"|"$/g, '').trim();
  const numv = s => { const c = clean(s); if (c === '') return NaN; const n = Number(c); return Number.isFinite(n) && n > -900 && n !== 9999 && n !== 99999 ? n : NaN; };

  /* Cosine of the solar zenith and the irradiance outside the atmosphere (low-precision almanac, about 0.01 degree). */
  function sun(ms, lat, lon) {
    const n = ms / DAY - 10957.5, g = (357.528 + 0.9856003 * n) * D2R, q = 280.46 + 0.9856474 * n;
    const l = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D2R, e = (23.439 - 4e-7 * n) * D2R;
    const dec = Math.asin(Math.sin(e) * Math.sin(l)), ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l)) / D2R;
    const gmst = 280.46062 + 360.98564737 * n, ha = (gmst + lon - ra) * D2R;
    const cosz = Math.sin(lat * D2R) * Math.sin(dec) + Math.cos(lat * D2R) * Math.cos(dec) * Math.cos(ha);
    const R = 1.00014 - 0.01671 * Math.cos(g) - 0.00014 * Math.cos(2 * g);
    return { cosz, ext: 1361.1 / (R * R) };
  }
  /* Erbs, Klein and Duffie (1982): share of diffuse light from the clearness index. */
  function erbs(kt) {
    if (kt <= 0.22) return 1 - 0.09 * kt;
    if (kt <= 0.8) return 0.9511 - 0.1604 * kt + 4.388 * kt * kt - 16.638 * kt ** 3 + 12.336 * kt ** 4;
    return 0.165;
  }
  /* A first guess at the civil clock, for charts and the hourly file only. */
  function clockGuess(lat, lon) { return lat > 6 && lat < 36 && lon > 68 && lon < 97.5 ? 5.5 : Math.round(lon / 15); }

  /* ---------- readers: each returns rows with t = the clock time written in the file, in ms ---------- */
  function readNasaJson(o) {
    const P = o.properties && o.properties.parameter, c = o.geometry && o.geometry.coordinates;
    if (!P || !P.ALLSKY_SFC_SW_DWN) throw new Error('This NASA file has no global irradiance (ALLSKY_SFC_SW_DWN).');
    const rows = Object.keys(P.ALLSKY_SFC_SW_DWN).map(k => {
      const v = n => (P[n] && P[n][k] != null ? numv(P[n][k]) : NaN);
      return { t: Date.UTC(+k.slice(0, 4), +k.slice(4, 6) - 1, +k.slice(6, 8), +k.slice(8, 10)), ghi: v('ALLSKY_SFC_SW_DWN'), dni: v('ALLSKY_SFC_SW_DNI'), dhi: v('ALLSKY_SFC_SW_DIFF'), temp: v('T2M'), wind: v('WS10M') };
    });
    const utc = (o.header && o.header.time_standard) === 'UTC';
    return { kind: 'nasa', source: 'NASA POWER', rows, lat: c[1], lon: c[0], elev: c[2], tz: utc ? 0 : Math.round(c[0] / 15), label: 'start' };
  }
  function readNasaCsv(lines) {
    const end = lines.findIndex(l => /-END HEADER-/.test(l)), head = lines.slice(0, end).join('\n');
    const la = head.match(/Latitude\s+(-?[\d.]+)/i), lo = head.match(/Longitude\s+(-?[\d.]+)/i), el = head.match(/=\s*(-?[\d.]+)\s*meters/i);
    const h = lines[end + 1].split(',').map(clean), ix = n => h.indexOf(n);
    if (ix('ALLSKY_SFC_SW_DWN') < 0 || ix('HR') < 0) throw new Error('This NASA file needs hourly global irradiance (ALLSKY_SFC_SW_DWN).');
    const g = (c, n) => (ix(n) < 0 ? NaN : numv(c[ix(n)]));
    const rows = lines.slice(end + 2).filter(Boolean).map(l => l.split(',')).map(c => ({ t: Date.UTC(+c[ix('YEAR')], +c[ix('MO')] - 1, +c[ix('DY')], +c[ix('HR')]), ghi: g(c, 'ALLSKY_SFC_SW_DWN'), dni: g(c, 'ALLSKY_SFC_SW_DNI'), dhi: g(c, 'ALLSKY_SFC_SW_DIFF'), temp: g(c, 'T2M'), wind: g(c, 'WS10M') }));
    const lon = lo ? +lo[1] : null;
    return { kind: 'nasa', source: 'NASA POWER', rows, lat: la ? +la[1] : null, lon, elev: el ? +el[1] : 0, tz: /in UTC/i.test(head) ? 0 : lon == null ? null : Math.round(lon / 15), label: 'start' };
  }
  function readPvgis(lines) {
    const head = lines.slice(0, 40).join('\n'), la = head.match(/Latitude[^:]*:\s*(-?[\d.]+)/i), lo = head.match(/Longitude[^:]*:\s*(-?[\d.]+)/i), el = head.match(/Elevation[^:]*:\s*(-?[\d.]+)/i);
    const off = head.match(/Irradiance Time Offset[^:]*:\s*(-?[\d.]+)/i), db = head.match(/Radiation database:\s*(\S+)/i);
    const hi = lines.findIndex(l => /^"?time(\(UTC\))?"?,/i.test(l)), h = lines[hi].split(',').map(clean), ix = n => h.indexOf(n);
    const tmy = ix('G(h)') >= 0, parts = ix('Gb(i)') >= 0;
    if (!tmy) {
      const slope = head.match(/Slope:\s*(-?[\d.]+)/i);
      if (!slope || +slope[1] !== 0 || (!parts && ix('G(i)') < 0)) throw new Error('This PVGIS file is for a tilted plane. Download the hourly data with slope 0 and "radiation components" ticked, so the app gets horizontal irradiance.');
    }
    const g = (c, n) => (ix(n) < 0 ? NaN : numv(c[ix(n)])), rows = [];
    for (let i = hi + 1; i < lines.length; i++) {
      const c = lines[i].split(','), m = /^(\d{4})(\d\d)(\d\d):(\d\d)(\d\d)$/.exec(clean(c[0]));
      if (!m) { if (rows.length) break; continue; }
      const r = { t: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]), temp: g(c, 'T2m'), wind: g(c, 'WS10m') };
      if (tmy) { r.ghi = g(c, 'G(h)'); r.dni = g(c, 'Gb(n)'); r.dhi = g(c, 'Gd(h)'); }
      else if (parts) { r.dhi = g(c, 'Gd(i)') + (ix('Gr(i)') < 0 ? 0 : g(c, 'Gr(i)')); r.ghi = g(c, 'Gb(i)') + r.dhi; r.dni = NaN; }
      else { r.ghi = g(c, 'G(i)'); r.dni = r.dhi = NaN; }
      rows.push(r);
    }
    return { kind: 'pvgis', source: tmy ? 'PVGIS typical year' : `PVGIS hourly${db ? ` (${db[1]})` : ''}`, rows, lat: la ? +la[1] : null, lon: lo ? +lo[1] : null, elev: el ? +el[1] : 0, tz: 0, label: 'mid', offsetMin: off ? +off[1] * 60 : 0, typical: tmy };
  }
  function readEpw(lines) {
    const a = lines[0].split(',').map(clean), rows = [];
    for (let i = 8; i < lines.length; i++) {
      const c = lines[i].split(','); if (c.length < 22) continue;
      rows.push({ t: Date.UTC(+c[0], +c[1] - 1, +c[2], +c[3]), ghi: numv(c[13]), dni: numv(c[14]), dhi: numv(c[15]), temp: numv(c[6]) > 90 ? NaN : numv(c[6]), wind: numv(c[21]) > 90 ? NaN : numv(c[21]) });
    }
    // PVGIS writes the moment of its satellite image into the comments, counted from the hour before the stamp
    const off = lines.slice(0, 8).join('\n').match(/Irradiance Time Offset[^:]*:\s*(-?[\d.]+)/i);
    return { kind: 'epw', source: `EPW, ${[a[1], a[3]].filter(x => x && !/^(-|unknown)$/i.test(x)).join(', ') || (off ? 'PVGIS' : 'typical year')}`, rows, lat: +a[6], lon: +a[7], elev: +a[9], tz: +a[8], label: off ? 'mid' : 'end', offsetMin: off ? (1 + +off[1]) * 60 : 0, typical: true };
  }
  function readTmy3(lines) {
    const a = lines[0].split(',').map(clean), h = lines[1].split(',').map(clean), ix = n => h.findIndex(x => x.startsWith(n));
    const k = { ghi: ix('GHI (W'), dni: ix('DNI (W'), dhi: ix('DHI (W'), temp: ix('Dry-bulb (C'), wind: ix('Wspd (m/s') }, rows = [];
    for (let i = 2; i < lines.length; i++) {
      const c = lines[i].split(','); if (c.length < 10) continue;
      const [m, d, y] = clean(c[0]).split('/').map(Number), [hh, mm] = clean(c[1]).split(':').map(Number), r = { t: Date.UTC(y, m - 1, d, hh, mm || 0) };
      for (const q in k) r[q] = k[q] < 0 ? NaN : numv(c[k[q]]);
      rows.push(r);
    }
    return { kind: 'tmy3', source: `NREL TMY3, ${a[1]}`, rows, lat: +a[4], lon: +a[5], elev: +a[6], tz: +a[3], label: 'end' };
  }

  const COL = {
    ghi: /^(ghi|g\(h\)|gh|glo(bal)?[ _-]?hor\w*|global horizontal.*|ssrd|shortwave_radiation|allsky_sfc_sw_dwn)\b/i,
    dni: /^(dni|gb\(n\)|dn|bn|beam|direct[ _]normal.*|direct_normal_irradiance|allsky_sfc_sw_dni)\b/i,
    dhi: /^(dhi|dif|diff|df|gd\(h\)|diffuse.*|diffuse_radiation|allsky_sfc_sw_diff)\b/i,
    temp: /^(t2m|temp(erature)?|tamb|t_?air|tdry|air[ _]?temp\w*|ambient[ _]?temp\w*|ambienttemperature|dry[ -]?bulb.*|temperature_2m)\b/i,
    wind: /^(ws\d*m?|wspd|wind[ _]?speed\w*|windvel|wind_speed_10m)\b/i,
  };
  function splitRow(l, d) { return l.split(d).map(clean); }
  function findHeader(lines) {
    for (let i = 0; i < Math.min(lines.length, 120); i++) for (const d of [',', ';', '\t']) {
      const h = splitRow(lines[i].replace(/^#/, ''), d);
      if (h.length >= 3 && h.some(x => COL.ghi.test(x) && !/clear/i.test(x))) {
        // the next non-empty line with as many cells has to hold numbers, or this is only a list of names
        const nx = lines.slice(i + 1, i + 4).map(l => splitRow(l, d)).find(c => c.length >= 3 && c.filter(x => Number.isFinite(numv(x))).length >= 2);
        if (nx) return { i, d, h };
      }
    }
    return null;
  }
  function metaOf(lines, hdr) {
    const out = { lat: null, lon: null, elev: null, tz: null }, pre = lines.slice(0, hdr.i), set = (k, v) => { if (out[k] == null && Number.isFinite(v)) out[k] = v; };
    // NSRDB and SAM: one line of names, the next with their values
    for (let i = 0; i + 1 < pre.length; i++) {
      const a = splitRow(pre[i], ','), b = splitRow(pre[i + 1], ','), at = re => { const j = a.findIndex(x => re.test(x)); return j < 0 ? NaN : numv(b[j]); };
      if (a.some(x => /^lat(itude)?$/i.test(x))) { set('lat', at(/^lat(itude)?$/i)); set('lon', at(/^(lon(gitude)?|lng)$/i)); set('elev', at(/^(elev(ation)?|altitude)/i)); set('tz', at(/^(time ?zone|tz)$/i)); }
    }
    const sa = pre.length && /Clean Power Research/.test(pre[0]) ? splitRow(pre[0], ',') : null; // SolarAnywhere: values by position
    if (sa) { set('tz', numv(sa[3])); set('lat', numv(sa[4])); set('lon', numv(sa[5])); set('elev', numv(sa[6])); }
    const text = pre.join('\n'), one = re => { const m = text.match(re); return m ? parseFloat(m[1]) : NaN; };
    set('lat', one(/lat(?:itude)?[^\d\n-]{0,25}(-?\d+\.?\d*)/i)); set('lon', one(/lon(?:gitude)?[^\d\n-]{0,25}(-?\d+\.?\d*)/i)); set('elev', one(/(?:elevation|altitude)[^\d\n-]{0,25}(-?\d+\.?\d*)/i));
    const u = text.match(/(?:UTC|GMT)\s*([+-])\s*(\d{1,2})(?::?(\d\d))?/i);
    if (u) set('tz', (u[1] === '-' ? -1 : 1) * (+u[2] + (+(u[3] || 0)) / 60)); else if (/\b(UTC|GMT)\b/.test(text)) set('tz', 0);
    return out;
  }
  function readTable(lines) {
    const H0 = findHeader(lines);
    if (!H0) throw new Error('No column of global horizontal irradiance (GHI) was found. Name the columns GHI, DNI, DHI, Temperature and Wind speed, with a date and time.');
    const { i, d, h } = H0, meta = metaOf(lines, H0), low = h.map(x => x.toLowerCase()), col = {};
    for (const k in COL) col[k] = h.findIndex(x => COL[k].test(x) && !/clear|dew|module|cell/i.test(x));
    const is = re => low.findIndex(x => re.test(x));
    const Y = is(/^(year|yr|yyyy)$/), M = is(/^(month|mo|mm)$/), D = is(/^(day|dy|dd)$/), HR = is(/^(hour|hr|hh)$/), MI = is(/^(minute|min)$/);
    const split = Y >= 0 && M >= 0 && D >= 0 && HR >= 0;
    const date = is(/^date\b(?!.?time)/), time = is(/^time\b(?!.?stamp)/), stamp = is(/^(period_?end|period_?start|observationtime\b.*|timestamp|date.?time|time.*|valid_time|index)$/);
    const two = !split && date >= 0 && time >= 0 && date !== time, sc = two ? -1 : stamp >= 0 ? stamp : date >= 0 ? date : 0;
    const body = []; for (let j = i + 1; j < lines.length; j++) if (lines[j]) { const c = splitRow(lines[j], d); if (c.length >= 3) body.push(c); }
    const text = c => (two ? `${c[date]} ${c[time]}` : c[sc]);
    let dayFirst = null, offset = null;
    if (!split) {
      for (const c of body) { const m = /^(\d{1,2})[./-](\d{1,2})[./-]\d{2,4}/.exec(text(c) || ''); if (!m) break; if (+m[1] > 12) { dayFirst = true; break; } if (+m[2] > 12) { dayFirst = false; break; } }
    }
    const rows = [], pre = lines.slice(0, i).join('\n'), minus9 = /no data value\s*-9\b/i.test(pre), solargis = /solargis/i.test(pre);
    for (const c of body) {
      let t;
      if (split) t = Date.UTC(+c[Y], +c[M] - 1, +c[D], +c[HR], MI < 0 ? 0 : +c[MI]);
      else {
        const s = text(c) || ''; let m = /^(\d{4})[-./]?(\d{1,2})[-./]?(\d{1,2})(?:[ T:]+(\d{1,2}):?(\d\d)?(?::?\d\d)?(?:\.\d+)?)?\s*(Z|[+-]\d\d:?\d\d)?/.exec(s);
        if (m) { t = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)); if (m[6]) { offset = m[6] === 'Z' ? 0 : (m[6][0] === '-' ? -1 : 1) * (+m[6].slice(1, 3) + +m[6].slice(-2) / 60); t -= offset * H; } }
        else if ((m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})[ T]+(\d{1,2}):(\d\d)/.exec(s))) {
          if (dayFirst === null) throw new Error('The dates could be day/month or month/day, and nothing in the file settles it. Use YYYY-MM-DD dates.');
          const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; t = Date.UTC(y, (dayFirst ? +m[2] : +m[1]) - 1, dayFirst ? +m[1] : +m[2], +m[4], +m[5]);
        } else continue;
      }
      if (!Number.isFinite(t)) continue;
      const r = { t }; for (const k in col) { r[k] = col[k] < 0 ? NaN : numv(c[col[k]]); if (minus9 && r[k] === -9 && k !== 'temp') r[k] = NaN; }
      rows.push(r);
    }
    const nsrdb = split && /NSRDB|PSM|^Source,Location/i.test(lines.slice(0, Math.max(i, 1)).join('\n'));
    const sname = sc >= 0 ? low[sc] : '', label = nsrdb || (split && MI >= 0) ? 'mid' : /End of Period/i.test(pre) ? 'end' : /period_?end/.test(sname) ? 'end' : /period_?start/.test(sname) ? 'start' : null;
    return { kind: nsrdb ? 'nsrdb' : 'table', source: nsrdb ? 'NSRDB' : solargis ? 'Solargis' : /Clean Power Research/.test(pre) ? 'SolarAnywhere' : 'Your file', rows, ...meta, elev: meta.elev, tz: offset != null ? 0 : meta.tz, label };
  }

  function parse(text, name) {
    const t = String(text).replace(/^\uFEFF/, '');
    let f;
    if (/^\s*\{/.test(t)) {
      let o; try { o = JSON.parse(t); } catch (e) { throw new Error('This JSON file could not be read.'); }
      if (o.messages && !o.properties) throw new Error(`NASA POWER refused the request: ${o.messages.join(' ')}`);
      if (!o.properties) throw new Error('This JSON file is not a NASA POWER file. Use the CSV download instead.');
      f = readNasaJson(o);
    } else {
      const lines = t.split(/\r?\n/);
      if (lines.slice(0, 40).some(l => /-END HEADER-/.test(l))) f = readNasaCsv(lines);
      else if (/^LOCATION,/i.test(lines[0])) f = readEpw(lines);
      else if (/GHI \(W\/m\^2\)/.test(lines[1] || '') && /^"?Date/i.test(lines[1])) f = readTmy3(lines);
      else if (lines.slice(0, 40).some(l => /^"?time(\(UTC\))?"?,/i.test(l)) && /Gb\(|G\(h\)|G\(i\)/.test(lines.slice(0, 40).join('\n'))) f = readPvgis(lines);
      else f = readTable(lines);
    }
    f.name = name || f.source;
    if (f.rows.length < 24 * 28) throw new Error(`Only ${f.rows.length} time steps could be read. The app needs at least one whole year.`);
    return f;
  }

  /* ---------- from rows to whole years ---------- */
  function stepOf(rows) {
    const c = {}; for (let i = 1; i < Math.min(rows.length, 3000); i++) { const d = Math.round((rows[i].t - rows[i - 1].t) / 60e3); if (d > 0) c[d] = (c[d] || 0) + 1; }
    return +Object.keys(c).sort((a, b) => c[b] - c[a])[0] || 60;
  }
  /* Minutes by which the light in the file comes later than the sun, from the clearer half of the days. */
  function clockOffset(utc, ghi, lat, lon) {
    const days = new Map();
    for (let i = 0; i < utc.length; i++) {
      const g = ghi[i], solar = utc[i] + lon * 240e3, k = Math.floor(solar / DAY), h = (solar - k * DAY) / 60e3;
      let d = days.get(k); if (!d) days.set(k, d = [0, 0, 0, 0, 0]);
      const s = sun(utc[i], lat, lon), e = Math.max(0, s.cosz) * s.ext;
      if (Number.isFinite(g) && g > 0) { d[0] += g; d[1] += g * h; }
      d[2] += e; d[3] += e * h; d[4]++;
    }
    const full = Math.max(...[...days.values()].map(d => d[4]));
    const ok = [...days.values()].filter(d => d[4] === full && d[0] > 0 && d[2] > 0).map(d => ({ k: d[0] / d[2], o: d[1] / d[0] - d[3] / d[2] })).sort((a, b) => b.k - a.k);
    const o = ok.slice(0, Math.max(5, ok.length >> 1)).map(x => x.o).sort((a, b) => a - b);
    return o.length ? o[o.length >> 1] : NaN;
  }

  /* opts: lat, lon, elev, tz (the file's clock, hours from UTC), shiftMin (extra shift the user sets), clock (display clock) */
  function build(f, opts) {
    const o = opts || {}, notes = [], warnings = [];
    const lat = o.lat != null ? o.lat : f.lat, lon = o.lon != null ? o.lon : f.lon;
    if (!(Math.abs(lat) <= 66) || !(Math.abs(lon) <= 180) || lat == null || lon == null) throw Object.assign(new Error('Enter the site\'s latitude (up to 66°) and longitude. The file does not give them.'), { need: 'site' });
    const elev = o.elev != null ? o.elev : Number.isFinite(f.elev) ? f.elev : 0;
    let rows = f.rows;
    let back = 0; for (let i = 1; i < rows.length; i++) if (rows[i].t < rows[i - 1].t) back++;
    const typical = !!f.typical || back > 0;
    const step = stepOf(rows);
    if (![60, 30, 15, 10, 5].includes(step)) throw new Error(`The time step is ${step} minutes. The app reads 60, 30, 15, 10 or 5 minutes.`);
    if (step < 15) throw new Error(`The time step is ${step} minutes. Average the file to 15 minutes first, to keep the run time sensible.`);
    const tzKnown = o.tz != null || f.tz != null, tz = o.tz != null ? o.tz : f.tz != null ? f.tz : clockGuess(lat, lon);
    const mid = f.label === 'start' ? step / 2 : f.label === 'end' ? -step / 2 : 0;
    // a typical year mixes months of different years: give them all one plain year before moving the clock
    const plain = t => { const d = new Date(t); return Date.UTC(2001, d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()); };
    const n0 = rows.length, utc = new Float64Array(n0);
    const base = ((f.offsetMin || 0) + mid) * 60e3 - tz * H + (o.shiftMin || 0) * 60e3;
    for (let i = 0; i < n0; i++) {
      let t = rows[i].t;
      if (typical) { const d = new Date(t); if (d.getUTCMonth() === 1 && d.getUTCDate() === 29) { utc[i] = NaN; continue; } t = plain(t); }
      utc[i] = t + base;
    }
    const G = Float64Array.from(rows, r => (r.ghi > 1500 ? NaN : r.ghi < 0 && r.ghi > -25 ? 0 : r.ghi < 0 ? NaN : r.ghi));
    const keep = []; for (let i = 0; i < n0; i++) if (Number.isFinite(utc[i])) keep.push(i);
    let off = clockOffset(Float64Array.from(keep, i => utc[i]), Float64Array.from(keep, i => G[i]), lat, lon), auto = 0;
    if ((f.label == null || !tzKnown) && o.shiftMin == null && Number.isFinite(off)) {
      auto = -Math.round(off / 30) * 30;
      if (auto) { for (let i = 0; i < n0; i++) utc[i] += auto * 60e3; off += auto; }
      notes.push(`The file does not say ${!tzKnown && f.label == null ? 'its time zone or what its times mark' : !tzKnown ? 'its time zone' : 'whether its times mark the start, middle or end of each step'}. The app lined it up with the sun${auto ? ` by moving it ${Math.abs(auto)} minutes ${auto > 0 ? 'later' : 'earlier'}` : ''}.`);
    }
    const clockOk = Math.abs(off) <= CLOCK_TOLERANCE_MIN;
    if (!clockOk) warnings.push(`The light in this file peaks ${Math.abs(off).toFixed(0)} minutes ${off > 0 ? 'after' : 'before'} the sun does at this place. Check the time zone and the coordinates before you use the result.`);

    // whole-hour solar time: keeps sunrise and sunset on the same calendar day everywhere
    const tzWork = Math.round(lon / 15), perHour = 60 / step, N = 8760 * perHour, years = new Map();
    let minute = null; const clash = { n: 0 };
    for (const i of keep) {
      const w = new Date(utc[i] + tzWork * H), y = typical ? 2001 : w.getUTCFullYear(), mo = w.getUTCMonth(), da = w.getUTCDate();
      if (mo === 1 && da === 29) continue;
      const m = (CUM[mo] + da - 1) * 1440 + w.getUTCHours() * 60 + w.getUTCMinutes(), k = Math.floor(m / step);
      if (minute === null) minute = m - k * step;
      let Y = years.get(y); if (!Y) years.set(y, Y = { year: y, utc0: 0, ghi: new Float64Array(N).fill(NaN), dhi: new Float64Array(N).fill(NaN), temp: new Float64Array(N).fill(NaN), wind: new Float64Array(N).fill(NaN), got: 0 });
      if (!Number.isNaN(Y.ghi[k])) clash.n++;
      const r = rows[i], g = G[i], s = sun(utc[i], lat, lon);
      let dh = NaN;
      if (Number.isFinite(g)) {
        if (Number.isFinite(r.dhi)) dh = r.dhi; else if (Number.isFinite(r.dni)) dh = g - Math.max(0, r.dni) * Math.max(0, s.cosz); else dh = s.cosz > LOW_SUN ? g * erbs(g / (s.ext * s.cosz)) : g;
        if (s.cosz <= LOW_SUN) dh = g; else dh = Math.max(dh, g - BEAM_CAP * s.cosz);
        dh = Math.min(g, Math.max(0, dh));
      }
      Y.ghi[k] = g; Y.dhi[k] = dh; Y.temp[k] = r.temp; Y.wind[k] = r.wind;
    }
    const all = [...years.values()].sort((a, b) => a.year - b.year), out = [], dropped = [];
    if (!all.some(Y => Y.temp.some(Number.isFinite))) throw new Error('This file has no air temperature. The yield depends on it, so add a temperature column or use another source.');
    const noWind = !all.some(Y => Y.wind.some(Number.isFinite));
    if (noWind) notes.push(`The file has no wind speed, so ${DEFAULT_WIND} m/s is used for module cooling.`);
    let filled = 0;
    for (const Y of all) {
      if (noWind) Y.wind.fill(DEFAULT_WIND);
      let miss = 0; for (let k = 0; k < N; k++) if (!(Number.isFinite(Y.ghi[k]) && Number.isFinite(Y.temp[k]) && Number.isFinite(Y.wind[k]))) miss++;
      if (miss > MAX_MISSING * N) { if (miss < N - 2 * 24 * perHour) dropped.push({ year: Y.year, missingPct: 100 * miss / N }); continue; }
      const dpd = 24 * perHour;
      for (const q of ['ghi', 'dhi', 'temp', 'wind']) { const a = Y[q], src = a.slice(); for (let k = 0; k < N; k++) if (!Number.isFinite(src[k])) { let s = 0, c = 0; for (let j = 1; j <= 15 && c < 2; j++) for (const z of [k - j * dpd, k + j * dpd]) { const v = src[((z % N) + N) % N]; if (Number.isFinite(v)) { s += v; c++; } } a[k] = c ? s / c : 0; } }
      filled += miss;
      let sum = 0, tg = 0, t = 0; for (let k = 0; k < N; k++) { sum += Y.ghi[k]; t += Y.temp[k]; if (Y.ghi[k] > 50) tg++; }
      out.push({ year: typical ? null : Y.year, ghi: Y.ghi, dhi: Y.dhi, temp: Y.temp, wind: Y.wind, ghiKwh: sum / perHour / 1000, meanTemp: t / N, missing: miss });
    }
    if (!out.length) throw new Error(`No year in this file is complete enough: at least ${Math.round((1 - MAX_MISSING) * 100)}% of the time steps are needed.${dropped.length ? ` Best: ${Math.max(...dropped.map(d => 100 - d.missingPct)).toFixed(0)}%.` : ''}`);
    if (clash.n > N * 0.01) warnings.push(`${clash.n} time steps appear more than once in the file. The last value was used.`);
    if (dropped.length) notes.push(`Left out as incomplete: ${dropped.map(d => `${d.year} (${d.missingPct < 99.5 ? d.missingPct.toFixed(0) : '>99'}% missing)`).join(', ')}.`);
    if (filled > 24) notes.push(`${filled} missing time steps were filled from the same time on nearby days.`);
    const some = k => rows.slice(0, 2000).some(r => Number.isFinite(r[k]));
    const split = some('dhi') ? 'file' : some('dni') ? 'dni' : 'erbs';
    if (split === 'erbs') notes.push('The file has no direct or diffuse light, so the app split the global value with the Erbs model. This makes the tilted-plane result less certain.');
    const ghi = out.reduce((a, y) => a + y.ghiKwh, 0) / out.length, air = out.reduce((a, y) => a + y.meanTemp, 0) / out.length;
    if (air < -25 || air > 40) throw new Error(`The mean air temperature is ${air.toFixed(0)}, which cannot be degrees Celsius. Check the temperature column and its units.`);
    if (ghi < 700 || ghi > 2800) warnings.push(`Global irradiation is ${ghi.toFixed(0)} kWh/m² a year, outside the range found on land (700 to 2,800). Check the units.`);
    return { kind: f.kind, source: f.source, name: f.name, typical, lat, lon, elev, step, perHour, minute, tzWork, clock: o.clock != null ? o.clock : f.tz ? f.tz : clockGuess(lat, lon), years: out, dropped, filled, notes, warnings, clockOffsetMin: off, clockOk, autoShiftMin: auto, split, ghi };
  }

  /* ---------- sources on the web ---------- */
  const NASA = 'https://power.larc.nasa.gov/api/temporal/hourly/point';
  const nasaUrl = (lat, lon, year, format) => `${NASA}?parameters=ALLSKY_SFC_SW_DWN,ALLSKY_SFC_SW_DIFF,ALLSKY_SFC_SW_DNI,T2M,WS10M&community=RE&longitude=${lon}&latitude=${lat}&start=${year}0101&end=${year}1231&format=${format || 'JSON'}&time-standard=UTC`;
  const pvgisUrl = (lat, lon) => `https://re.jrc.ec.europa.eu/api/v5_3/seriescalc?lat=${lat}&lon=${lon}&components=1&angle=0&aspect=0&outputformat=csv&browser=1`;
  /* Years one by one, a few at a time, so one slow answer does not hold up the rest. */
  async function fetchNasa(lat, lon, from, to, { fetcher, progress, signal, parallel = 3 } = {}) {
    const get = fetcher || ((u, o) => fetch(u, o)), list = []; for (let y = from; y <= to; y++) list.push(y);
    const got = {}, failed = []; let next = 0, done = 0;
    const one = async y => {
      for (let a = 0; ; a++) {
        try {
          const r = await get(nasaUrl(lat, lon, y), { signal });
          if (!r.ok) throw Object.assign(new Error(`NASA POWER answered ${r.status}`), { retry: r.status === 429 || r.status >= 500 });
          return readNasaJson(await r.json());
        } catch (e) { if ((signal && signal.aborted) || a >= 2 || e.retry === false) throw e; await new Promise(z => setTimeout(z, 1500 * (a + 1))); }
      }
    };
    const lane = async () => { while (next < list.length) { const y = list[next++]; try { got[y] = await one(y); } catch (e) { if (signal && signal.aborted) throw e; failed.push({ year: y, why: e.message }); if (failed.length > 3 && !Object.keys(got).length) { next = list.length; } } if (progress) progress(++done, list.length); } };
    await Promise.all(Array.from({ length: Math.min(parallel, list.length) }, lane));
    const ys = Object.keys(got).sort();
    if (!ys.length) throw new Error(`NASA POWER could not be reached (${failed[0] ? failed[0].why : 'no answer'}).`);
    const f = got[ys[0]]; f.rows = [].concat(...ys.map(y => got[y].rows)); f.name = `NASA POWER ${ys[0]} to ${ys[ys.length - 1]}`; f.failed = failed;
    return f;
  }
  return { parse, build, sun, erbs, clockGuess, nasaUrl, pvgisUrl, fetchNasa, CUM, MLEN };
})();
if (typeof module !== 'undefined') module.exports = Weather;
