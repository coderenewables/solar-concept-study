/* The plant: turns a few concept-stage choices into SAM inputs, runs every weather year, and splits the
   difference between gross and net into the loss items LossStack and WattOdds use. */
const Plant = (() => {
  'use strict';
  const SAM = typeof Presets !== 'undefined' ? Presets : require('./presets.js');
  const INVERTERS = 40;            // the plant is simulated at about 100 MWac and scaled, so its DC/AC ratio is exact to 0.01%
  const STRING_VOLTS = 1160;       // string voltage at standard conditions, which sets modules per string
  const STC_CELL = 25;
  const ABSORB = 0.9;              // share of light turned into heat or power, in both SAM's and PVsyst's formula
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const MODULES = SAM.modules;

  const defaults = () => ({
    name: '', dcMWp: 130, acMW: 100, mount: 'tracker', tilt: null, azimuth: null, gcr: null, rotlim: 55, module: 'topcon', albedo: 0.2,
    soiling: 2.5, lid: null, mismatch: 1, dcWiring: 1.5, acLoss: 1.2, uc: 29, uv: 0,
  });
  /* Every choice filled in and inside the range SAM accepts. */
  function settle(cfg, lat) {
    const d = defaults(), c = { ...d, ...cfg }, n = (v, x) => (v == null || v === '' || !Number.isFinite(+v) ? x : +v);
    c.mount = c.mount === 'fixed' ? 'fixed' : 'tracker';
    c.module = MODULES[c.module] ? c.module : d.module;
    c.dcMWp = clamp(n(c.dcMWp, d.dcMWp), 0.01, 1e5); c.acMW = clamp(n(c.acMW, d.acMW), 0.01, 1e5);
    c.tilt = clamp(n(c.tilt, c.mount === 'tracker' ? 0 : Math.round(clamp(Math.abs(lat) < 25 ? 0.87 * Math.abs(lat) : 0.76 * Math.abs(lat) + 3.1, 10, 45))), 0, 60);
    if (c.mount === 'tracker') c.tilt = 0;
    c.azimuth = ((n(c.azimuth, lat >= 0 ? 180 : 0) % 360) + 360) % 360; if (c.mount === 'tracker') c.azimuth = lat >= 0 ? 180 : 0;
    c.gcr = clamp(n(c.gcr, c.mount === 'tracker' ? 0.4 : 0.5), 0.15, 0.9);
    c.rotlim = clamp(n(c.rotlim, d.rotlim), 20, 85);
    c.albedo = clamp(n(c.albedo, d.albedo), 0.05, 0.9);
    c.lid = clamp(n(c.lid, [0.5, 1.5, 2.5][MODULES[c.module].lidChoice]), 0, 15);
    for (const k of ['soiling', 'mismatch', 'dcWiring', 'acLoss']) c[k] = clamp(n(c[k], d[k]), 0, 30);
    c.uc = clamp(n(c.uc, d.uc), 10, 60); c.uv = clamp(n(c.uv, d.uv), 0, 10);
    c.dcac = c.dcMWp / c.acMW;
    return c;
  }

  function resource(wx, Y) {
    const N = Y.ghi.length, a = () => new Float64Array(N), r = { lat: wx.lat, lon: wx.lon, tz: wx.tzWork, elev: wx.elev, year: a(), month: a(), day: a(), hour: a(), minute: a() };
    let mo = 0, da = 1;
    for (let k = 0, d = 0; d < 365; d++) {
      for (let h = 0; h < 24; h++) for (let q = 0; q < wx.perHour; q++, k++) { r.year[k] = Y.year || 2001; r.month[k] = mo + 1; r.day[k] = da; r.hour[k] = h; r.minute[k] = q * wx.step + wx.minute; }
      if (++da > [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo]) { da = 1; mo++; }
    }
    r.gh = Y.ghi; r.df = Y.dhi; r.tdry = Y.temp; r.wspd = Y.wind;
    return r;
  }
  /* Cell temperature as PVsyst writes it: Ta + G x 0.9 x (1 - efficiency) / (Uc + Uv x wind). SAM's own formula is
     Ta + G / 800 x (NOCT - 20) x (1 - efficiency / 0.9) x 9.5 / (5.7 + 3.8 x 0.51 x wind), so a NOCT and a wind series
     exist that make the two identical. SAM uses the wind for nothing else here. SAM's default (the listed NOCT and the
     file's wind) gave 0.7 points more temperature loss than Uc 29 on a typical year in Italy and 1.2 points less in
     windy Colorado, so this is a choice of convention: it does not lean on coarse-grid wind, and reviewers know it. */
  function cooling(c, m, wind) {
    const eff = m.watt / (1000 * m.area), noct = 20 + 800 * ABSORB * (1 - eff) / ((1 - eff / ABSORB) * c.uc);
    return { noct, wind: Float64Array.from(wind, v => (9.5 * (1 + c.uv * Math.max(0, v) / c.uc) - 5.7) / (3.8 * 0.51)) };
  }
  function samInputs(c, wx, Y, opt) {
    const m = MODULES[c.module], mps = Math.max(1, Math.round(STRING_VOLTS / m.sam.cec_v_mp_ref)), paco = SAM.sam.inv_snl_paco, cool = cooling(c, m, Y.wind), sun = resource(wx, Y); sun.wspd = cool.wind;
    const strings = Math.round(c.dcac * INVERTERS * paco / (m.watt * mps));
    const o = {
      ...SAM.sam, ...m.sam, solar_resource_data: sun, cec_t_noct: cool.noct, cec_standoff: 6, cec_height: 0, irrad_mode: 2, sky_model: 2,
      albedo: Array(12).fill(c.albedo), use_wf_albedo: 0,
      cec_is_bifacial: m.bifacial ? 1 : 0, cec_bifaciality: m.bifaciality, cec_bifacial_ground_clearance_height: c.mount === 'tracker' ? 1.7 : 1,
      inverter_count: INVERTERS, subarray1_nstrings: strings, subarray1_modules_per_string: mps, system_capacity: strings * mps * m.watt / 1000,
      subarray1_track_mode: c.mount === 'tracker' ? 1 : 0, subarray1_tilt: c.tilt, subarray1_azimuth: c.azimuth, subarray1_gcr: c.gcr,
      subarray1_rotlim: c.rotlim, subarray1_backtrack: 1, subarray1_shade_mode: m.thinFilm ? 2 : 1, subarray1_nmody: c.mount === 'tracker' ? 1 : 2, subarray1_nmodx: mps,
      subarray1_soiling: Array(12).fill(c.soiling), subarray1_nameplate_loss: c.lid, subarray1_mismatch_loss: c.mismatch, subarray1_diodeconn_loss: 0,
      subarray1_dcwiring_loss: c.dcWiring, subarray1_tracking_loss: 0, acwiring_loss: c.acLoss, transmission_loss: 0,
    };
    if (opt && opt.cell25) { o.subarray1_use_custom_cell_temp = 1; o.subarray1_custom_cell_temp_array = new Float64Array(Y.ghi.length).fill(STC_CELL); }
    return { inputs: o, kwDc: strings * mps * m.watt / 1000, kwAc: INVERTERS * paco / 1000, area: strings * mps * m.area };
  }
  const NUM = ['annual_gh', 'annual_poa_nom', 'annual_poa_shaded', 'annual_poa_shaded_soiled', 'annual_poa_front', 'annual_poa_eff', 'annual_dc_nominal', 'annual_dc_gross', 'annual_dc_invmppt_loss', 'annual_dc_net', 'annual_ac_gross', 'annual_inv_cliploss', 'annual_energy'];

  /* One weather year: annual sums per kWp of DC (kWh), per m2 for irradiation, plus the hourly or sub-hourly output. */
  function runYear(Sam, c, wx, Y, opt) {
    const q = samInputs(c, wx, Y, opt), r = Sam.run(q.inputs, NUM, ['gen', 'subarray1_dc_gross', 'subarray1_ss_derate']);
    let full = 0; const g = r.subarray1_dc_gross, d = r.subarray1_ss_derate, h = 1 / wx.perHour;
    for (let i = 0; i < g.length; i++) full += (d[i] > 0 ? g[i] / d[i] : g[i]) * h;
    const k = q.kwDc, a = q.area, sumG = g.reduce((x, y) => x + y, 0) * h;
    const out = {
      year: Y.year, ghi: r.annual_gh / 1000, poa: r.annual_poa_nom / a, shaded: r.annual_poa_shaded / a, soiled: r.annual_poa_shaded_soiled / a, front: r.annual_poa_front / a, eff: r.annual_poa_eff / a,
      dcNom: r.annual_dc_nominal / k, dcPre: r.annual_dc_gross / k * (sumG > 0 ? full / sumG : 1), dcGross: r.annual_dc_gross / k, dcNet: r.annual_dc_net / k,
      acUnclipped: (r.annual_ac_gross + r.annual_inv_cliploss) / k, ac: r.annual_ac_gross / k, net: r.annual_energy / k,
    };
    if (opt && opt.cell25) return out;
    if (!(out.net > 0)) throw new Error('SAM returned no energy for this plant.');
    const gen = new Float32Array(r.gen.length); for (let i = 0; i < gen.length; i++) gen[i] = r.gen[i] / k; // kW per kWp
    out.gen = gen;
    return out;
  }

  const KEYS = ['ghi', 'poa', 'shaded', 'soiled', 'front', 'eff', 'dcNom', 'dcPre', 'dcGross', 'dcNet', 'acUnclipped', 'ac', 'net'];
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;

  /* The long-term result from the yearly ones. cold: the same plant in the typical year with cells held at 25 C. */
  function combine(c, wx, runs, cold, repIndex) {
    const A = {}; KEYS.forEach(k => { A[k] = mean(runs.map(r => r[k])); });
    const L = f => 100 * (1 - f), rep = runs[repIndex];
    const shadeDc = A.dcGross / A.dcPre, tempF = (rep.dcPre / rep.dcNom) / (cold.dcPre / cold.dcNom), modF = A.dcPre / A.dcNom;
    const mm = 1 - c.mismatch / 100, wir = 1 - c.dcWiring / 100, lid = 1 - c.lid / 100;
    const losses = {
      shading_near: L((A.shaded / A.poa) * shadeDc), soiling: L(A.soiled / A.shaded), iam: L(A.front / A.soiled), bifacial: L(A.eff / A.front),
      temperature: L(tempF), low_light: L(modF / tempF), lid: c.lid, mismatch: c.mismatch, dc_wiring: c.dcWiring,
      inverter: L(A.acUnclipped / (A.dcGross * mm * wir * lid)), clipping: L(A.ac / A.acUnclipped), ac_loss: L(A.net / A.ac),
    };
    const poaRatio = A.poa / A.ghi, gross = c.dcMWp * A.ghi * poaRatio / 1000, netSam = c.dcMWp * A.net / 1000;
    // dcNom is nameplate x irradiation; its tiny departure from 1 comes from SAM rounding the module efficiency
    const closure = gross * Object.values(losses).reduce((f, l) => f * (1 - l / 100), 1) / netSam - 1;
    const nets = runs.map(r => r.net), m = mean(nets), n = nets.length;
    const sd = n > 1 ? Math.sqrt(nets.reduce((s, v) => s + (v - m) ** 2, 0) / (n - 1)) / m * 100 : null;
    return { years: runs.map(r => ({ year: r.year, ghi: r.ghi, poa: r.poa, net: r.net })), avg: A, losses, ghi: A.ghi, poaRatio, grossGWh: gross, samGWh: netSam, closure, iavPct: sd, repYear: rep.year, n };
  }
  /* The run closest to the long-term mean stands for a typical year in the hourly file and the design sweep. */
  const typicalIndex = runs => { const m = mean(runs.map(r => r.net)); let b = 0; runs.forEach((r, i) => { if (Math.abs(r.net - m) < Math.abs(runs[b].net - m)) b = i; }); return b; };

  /* Output of the typical year moved to the site's clock, one value per clock hour (kW per kWp), scaled to the long-term mean. */
  function hourly(wx, run, target) {
    const N = 8760, out = new Float64Array(N), per = wx.perHour, step = 60 / per, f = target / run.net;
    const shift = (wx.clock - wx.tzWork) * 60; // minutes to add to the working clock
    for (let k = 0; k < run.gen.length; k++) {
      // each step covers step minutes centred on its time stamp
      const from = k * step + wx.minute - step / 2 + shift;
      let a = from; const end = from + step;
      while (a < end - 1e-9) { const h = Math.floor(a / 60 + 1e-9), b = Math.min(end, (h + 1) * 60); out[((h % N) + N) % N] += run.gen[k] * f * (b - a) / 60; a = b; }
    }
    return out;
  }
  function monthly(hours) { const o = Array(12).fill(0); let k = 0; [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31].forEach((d, m) => { for (let i = 0; i < d * 24; i++) o[m] += hours[k++]; }); return o; }

  /* Design options around the chosen plant: DC/AC against row spacing (or tilt, for fixed rows). */
  function sweepPlan(c) {
    const gcr = [0.3, 0.35, 0.4, 0.45, 0.5].map(g => +(g + (c.mount === 'fixed' ? 0.1 : 0)).toFixed(2));
    if (c.mount === 'fixed') {
      const t0 = Math.round(c.tilt), rows = [...new Set([-10, -5, 0, 5, 10].map(d => clamp(t0 + d, 0, 60)))];
      return { rows: { key: 'tilt', label: 'Tilt', unit: '°', values: rows }, cols: { key: 'gcr', label: 'Ground cover ratio', values: gcr } };
    }
    return { rows: { key: 'dcac', label: 'DC/AC', values: [1.1, 1.2, 1.3, 1.4, 1.5] }, cols: { key: 'gcr', label: 'Ground cover ratio', values: gcr } };
  }
  const variant = (c, o) => { const v = { ...c, ...o }; if (o.dcac) v.dcMWp = c.acMW * o.dcac; v.dcac = v.dcMWp / v.acMW; return v; };

  return { MODULES, cooling, defaults, settle, samInputs, runYear, combine, typicalIndex, hourly, monthly, sweepPlan, variant, INVERTERS };
})();
if (typeof module !== 'undefined') module.exports = Plant;
