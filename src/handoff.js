/* Hand-off: one project file that LossStack and WattOdds both open, and the same content for the shared suite project.
   Values SAM worked out go in as entered numbers; everything SAM does not model stays at the tools' own starting values. */
const Handoff = (() => {
  'use strict';
  const node = typeof module !== 'undefined' && typeof require !== 'undefined';
  const Lib = typeof Library !== 'undefined' ? Library : node ? require('../vendor/wattodds/library.js') : null;
  const Eng = typeof Engine !== 'undefined' ? Engine : node ? require('../vendor/wattodds/engine.js') : null;
  const LS = typeof LossStack !== 'undefined' ? LossStack : node ? require('../vendor/lossstack/engine.js') : null;
  const Items = typeof WATTODDS_ITEMS !== 'undefined' ? WATTODDS_ITEMS : node ? require('../vendor/lossstack/wattodds-items.js') : null;
  const VERSION = '0.1.0', IAV_MIN_YEARS = 10, LONG_RECORD = 15;
  const r4 = v => +(+v).toFixed(4);
  const line = (x, pts) => { if (x <= pts[0][0]) return pts[0][1]; for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) { const [a, b] = pts[i - 1], [c, d] = pts[i]; return b + (d - b) * (x - a) / (c - a); } return pts[pts.length - 1][1]; };

  /* Uncertainty for each simulated loss: a line through WattOdds' own option values for that item. */
  const SIGMA = {
    shading_near: L => line(L, [[0.5, 0.3], [1.5, 0.7], [3, 1.5], [10, 3]]),
    soiling: L => line(L, [[0, 0.3], [1, 0.5], [2.5, 1], [5, 2], [10, 4]]),
    iam: () => 0.5, low_light: () => 0.8,
    bifacial: L => line(-L, [[0, 0], [4, 1.5], [6, 2], [12, 4]]),
    temperature: L => line(L, [[3, 1], [5.5, 1.2], [8, 1.5]]),
    lid: L => line(L, [[0.5, 0.3], [1.5, 0.7], [2.5, 1.2]]),
    mismatch: () => 0.5, dc_wiring: () => 0.5, inverter: () => 0.5, ac_loss: () => 0.4,
    clipping: (L, sub) => Math.max(0.2, (sub ? 0.25 : 0.5) * L), // LossStack's rule for a time-series result
  };
  const SIM = Object.keys(SIGMA);
  const SAT = [
    'Commercial data, validated in the region', 'Commercial data, little validation nearby', 'Free public data (NASA POWER, PVGIS, NSRDB)',
  ];
  const satDefault = kind => (kind === 'nasa' || kind === 'pvgis' || kind === 'nsrdb' || kind === 'epw' || kind === 'tmy3' ? 2 : 1);

  /* r: Plant.combine's result; c: settled plant; wx: Weather.build's; opt: { name, sat, hours (kW per kWp, 8760) } */
  function state(c, wx, r, opt) {
    const s = LS.defaultState(Items, 'solar'); s.tech = 'solar'; s.name = (opt && opt.name) || '';
    const M = Plant_().MODULES[c.module], ghi = +r.ghi.toFixed(1); // one decimal reads well in both tools; the ratio keeps the product
    Object.assign(s.solar, { dcMWp: c.dcMWp, acMW: c.acMW, mount: c.mount, bifacial: M.bifacial, grossMode: 'irradiation', ghi, poaRatio: +(r.ghi * r.poaRatio / ghi).toFixed(6) });
    for (const id of SIM) {
      if (id === 'bifacial' && !M.bifacial) continue;
      const L = r.losses[id];
      s.items[id] = { mode: 'entered', choice: s.items[id].choice, entered: { L: r4(L), s: +SIGMA[id](L, wx.perHour > 1).toFixed(2), iav: 0 } };
    }
    return LS.sanitize(Items, s);
  }
  function Plant_() { return typeof Plant !== 'undefined' ? Plant : require('./plant.js'); }
  function toB64(a) {
    const u8 = new Uint8Array(Float32Array.from(a).buffer);
    if (typeof Buffer !== 'undefined') return Buffer.from(u8).toString('base64');
    let t = ''; for (let i = 0; i < u8.length; i += 0x8000) t += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(t);
  }
  function project(c, wx, r, opt) {
    const o = opt || {}, st = state(c, wx, r, o), p = LS.toWattOdds(Items, st), blank = Lib.blankProject('solar');
    const ent = s => ({ mode: 'entered', entered: { L: 0, s } }), pick = i => ({ mode: 'desc', choice: i });
    const n = r.n, real = !wx.typical;
    p.meta.name = st.name || `${+c.acMW.toFixed(1)} MWac solar concept`;
    p.meta.site = `${Math.abs(wx.lat).toFixed(4)}°${wx.lat >= 0 ? 'N' : 'S'}, ${Math.abs(wx.lon).toFixed(4)}°${wx.lon >= 0 ? 'E' : 'W'}`;
    p.meta.notes = `Concept-stage yield from SolarYield ${VERSION} with SAM's photovoltaic model. Weather: ${wx.source}, ${real ? `${n} year${n > 1 ? 's' : ''} (${r.years[0].year}${n > 1 ? ` to ${r.years[n - 1].year}` : ''})` : 'one typical year'}. Simulated: irradiation, ${SIM.map(id => id.replace(/_/g, ' ')).join(', ')}. Every other item is a starting value: set it for your site.`;
    p.setup = { solarSource: 'satellite' };
    Object.assign(p.items, {
      sat_model: pick(o.sat == null ? satDefault(wx.kind) : o.sat),
      irr_lt: real && n >= LONG_RECORD ? pick(0) : real && n < IAV_MIN_YEARS ? pick(1) : { mode: 'default' },
      ghi_iav: real && n >= IAV_MIN_YEARS ? ent(+r.iavPct.toFixed(2)) : { mode: 'default' },
      transposition: pick(wx.split === 'erbs' ? 2 : c.mount === 'tracker' ? 1 : 0),
    });
    if (o.hours) p.supply = { ...blank.supply, latitude: +wx.lat.toFixed(2), profile: { kind: 'upload', name: 'SolarYield typical year', rows: 8760, solar: toB64(Float32Array.from(o.hours, v => Math.max(0, v) * c.dcMWp)) } };
    p.solaryield = { schema: 'solaryield/1', version: VERSION, plant: { dcMWp: c.dcMWp, acMW: c.acMW, mount: c.mount, tilt: c.tilt, azimuth: c.azimuth, gcr: c.gcr, rotlim: c.rotlim, module: c.module, albedo: c.albedo, soiling: c.soiling, lid: c.lid, mismatch: c.mismatch, dcWiring: c.dcWiring, acLoss: c.acLoss, uc: c.uc, uv: c.uv },
      weather: { source: wx.source, lat: wx.lat, lon: wx.lon, elev: wx.elev, stepMin: wx.step, clock: wx.clock, years: r.years.map(y => y.year), typical: wx.typical }, sat: o.sat == null ? satDefault(wx.kind) : o.sat };
    return p;
  }
  /* The two tools' own engines on that file, so the numbers on the page are the numbers they will show. */
  function evaluate(p) {
    const w = Eng.evaluate(Lib.normalise(JSON.parse(JSON.stringify(p))), Lib), l = LS.compute(Items, p.lossstack.state);
    return { watt: w, loss: l };
  }
  function suiteSections(p) {
    const e = evaluate(p), l = e.loss, f = e.watt.H[1];
    return {
      lossstack: { state: l.state, summary: { grossGWh: l.gross, net1GWh: l.net1, netNoStore1GWh: l.netNoStore1, netNGWh: l.netN, lossPct1: l.lossPct1, sigma1: l.sigma1, sigmaN: l.sigmaN, years: l.state.years, capacityMW: l.capacityMW }, wattoddsProject: p, appliedFrom: {} },
      wattodds: { project: p, summary: { p50GWh: f.p50, p90GWh: f.pv.P90, sigmaPct: f.sigma, horizon: 1 }, appliedFrom: {} },
    };
  }
  /* One value per hour of a 365-day year, which WattOdds' battery stage reads as a single plant. */
  const hourlyCsv = (c, hours) => 'ac_mw\n' + Array.from(hours, v => (Math.max(0, v) * c.dcMWp).toFixed(4)).join('\n') + '\n';
  return { VERSION, SIGMA, SIM, SAT, satDefault, IAV_MIN_YEARS, state, project, evaluate, suiteSections, hourlyCsv };
})();
if (typeof module !== 'undefined') module.exports = Handoff;
