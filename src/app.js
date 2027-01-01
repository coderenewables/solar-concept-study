/* The page: inputs, the worker pool, charts and the hand-off buttons. All numbers come from Plant, LossStack and WattOdds. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id), KEY = 'solaryield-v1';
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const f = (v, d = 0) => (Number.isFinite(v) ? v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }).replace('-', '\u2212') : '–');
  const sum = a => a.reduce((x, y) => x + y, 0), MON = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
  const NUMS = ['dcMWp', 'acMW', 'tilt', 'azimuth', 'gcr', 'rotlim', 'albedo', 'soiling', 'lid', 'mismatch', 'dcWiring', 'acLoss', 'uc', 'uv'];
  const now = new Date(), lastYear = now.getUTCFullYear() - (now.getUTCMonth() >= 6 ? 1 : 2);
  const S = { cfg: Plant.defaults(), name: '', sat: null, lat: null, lon: null, y0: lastYear - 19, y1: lastYear, parsed: null, example: true, wx: null, runs: null, res: null, sweep: null, sent: null };

  /* ---------- SAM in workers ---------- */
  const Pool = (() => {
    let module = null, workers = [], queue = [], version = '', local = false, nextId = 1; const open = new Map();
    const count = () => { const small = /Mobi|Android|iPhone|iPad/.test(navigator.userAgent) || (navigator.deviceMemory || 8) <= 4; return Math.max(1, Math.min(small ? 2 : 6, (navigator.hardwareConcurrency || 2) - (small ? 0 : 1))); };
    async function start() {
      if (typeof DecompressionStream === 'undefined' || typeof WebAssembly === 'undefined') throw new Error('This browser is too old to run SAM. Use a current version of Chrome, Edge, Firefox or Safari.');
      const b = atob($('wasm').textContent.trim()), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
      $('wasm').remove();
      const bytes = await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
      module = await WebAssembly.compile(bytes);
      const src = ['js-engine', 'js-sam', 'js-presets', 'js-plant', 'js-worker'].map(i => $(i).textContent).join('\n;\n');
      try {
        const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
        const first = await spawn(url); version = first.version; workers.push(first);
        const more = await Promise.allSettled(Array.from({ length: count() - 1 }, () => spawn(url))); more.forEach(x => { if (x.status === 'fulfilled') workers.push(x.value); });
      } catch (e) { local = true; const s = document.createElement('script'); s.textContent = $('js-engine').textContent; document.head.appendChild(s); await Sam.init(window.createSamPv, module); }
      return workers.length || 1;
    }
    const spawn = url => new Promise((ok, bad) => {
      const w = new Worker(url), o = { w, job: null }, t = setTimeout(() => bad(new Error('timeout')), 30000);
      w.onerror = e => { clearTimeout(t); bad(new Error(e.message)); };
      w.onmessage = e => { clearTimeout(t); if (!e.data.ready) return bad(new Error(e.data.error)); w.onmessage = m => settle(o, m.data); w.onerror = m => settle(o, { id: o.job && o.job.id, error: m.message || 'The SAM worker stopped.' }); ok(o); };
      w.postMessage({ module });
    });
    function settle(o, d) { const j = o.job; o.job = null; if (j && j.id === d.id) { open.delete(j.id); d.error ? j.bad(new Error(d.error)) : j.ok(d.r); } pump(); }
    function pump() {
      if (local) { if (!queue.length || pump.busy) return; pump.busy = true; const j = queue.shift(); setTimeout(() => { try { j.ok(Plant.runYear(Sam, j.c, j.wx, j.y, j.opt)); } catch (e) { j.bad(e); } pump.busy = false; pump(); }, 15); return; }
      for (const o of workers) if (!o.job && queue.length) { const j = o.job = queue.shift(); o.w.postMessage({ id: j.id, c: j.c, wx: j.wx, y: j.y, opt: j.opt }); }
    }
    const run = (c, wx, y, opt) => new Promise((ok, bad) => { const { lat, lon, elev, tzWork, perHour, step, minute } = wx; queue.push({ id: nextId++, c, wx: { lat, lon, elev, tzWork, perHour, step, minute }, y, opt, ok, bad }); pump(); });
    const cancel = () => { const q = queue; queue = []; q.forEach(j => j.bad(Object.assign(new Error('cancelled'), { cancelled: true }))); };
    return { start, run, cancel, get size() { return workers.length; } };
  })();

  /* ---------- running ---------- */
  let gen = 0, timer = 0, ready = false;
  const status = (text, part, bad) => { $('status').hidden = !text; $('stText').textContent = text || ''; $('stText').className = bad ? 'note err' : 'note'; $('stBar').parentNode.hidden = !!bad; $('stBar').style.width = `${Math.round(100 * (part || 0))}%`; };
  const schedule = ms => { clearTimeout(timer); timer = setTimeout(recompute, ms == null ? 500 : ms); };
  async function recompute() {
    if (!ready || !S.wx) return;
    const g = ++gen; Pool.cancel(); S.sweep = null; $('sProg').hidden = true;
    const wx = S.wx, c = Plant.settle(S.cfg, wx.lat), total = wx.years.length + 1; let done = 0;
    document.body.classList.add('busy');
    const tick = () => { if (g === gen) status(`Running SAM: ${Math.min(++done, total)} of ${total}`, done / total); };
    status(`Running SAM: 0 of ${total}`, 0);
    try {
      const runs = await Promise.all(wx.years.map(y => Pool.run(c, wx, y).then(r => { tick(); return r; })));
      if (g !== gen) return;
      const i = Plant.typicalIndex(runs), cold = await Pool.run(c, wx, wx.years[i], { cell25: true }); tick();
      if (g !== gen) return;
      S.c = c; S.runs = runs; S.rep = i; S.res = Plant.combine(c, wx, runs, cold, i); S.hours = Plant.hourly(wx, runs[i], S.res.avg.net);
      finish(); status('');
    } catch (e) { if (e.cancelled || g !== gen) return; status(e.message, 0, true); }
    if (g === gen) document.body.classList.remove('busy');
  }
  function finish() {
    if (!S.res) return;
    S.proj = Handoff.project(S.c, S.wx, S.res, { name: S.name || (S.example ? 'Example solar concept' : ''), sat: S.sat, hours: S.hours }); S.ev = Handoff.evaluate(S.proj);
    S.post = S.ev.loss.net1 / S.res.samGWh; // everything SAM does not model: availability, grid, export line, horizon, spectrum
    render();
  }

  /* ---------- results ---------- */
  const tip = (t, l) => `tabindex="0" role="img" aria-label="${esc(l || t).replace(/\n/g, ', ')}" data-tip="${esc(t)}"`;
  function niceMax(v) { const p = 10 ** Math.floor(Math.log10(v)); return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map(k => k * p).find(k => k >= v * 1.0001) || 10 * p; }
  function columns(el, vals, labels, tips, o) {
    const W = o.w || 440, H = 190, L = 40, B = 20, T = 14, n = vals.length, hi = o.hi, lo = o.lo || 0, y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo)), slot = (W - L - 4) / n, bw = Math.min(24, slot - 2), every = Math.ceil(n / 12);
    let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc(o.label)}">`;
    o.ticks.forEach(t => { s += `<line class="${t === 0 ? 'bl' : 'gl'}" x1="${L}" x2="${W - 2}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${o.fmt(t)}</text>`; });
    vals.forEach((v, i) => {
      const x = L + slot * i + (slot - bw) / 2, a = y(Math.max(0, v)), b = y(Math.min(0, v)), h = Math.max(1, b - a), r = Math.min(4, h, bw / 2);
      const d = v >= 0 ? `M${x} ${b}V${b - h + r}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${b}z` : `M${x} ${a}V${a + h - r}q0 ${r} ${r} ${r}h${bw - 2 * r}q${r} 0 ${r} ${-r}V${a}z`;
      s += `<g ${tip(tips[i])}><rect class="hit" x="${L + slot * i}" y="${T}" width="${slot}" height="${H - T - B}"/><path class="mk" d="${d}"/></g>`;
      if (i % every === 0) s += `<text x="${x + bw / 2}" y="${H - 5}" text-anchor="middle">${labels[i]}</text>`;
    });
    el.innerHTML = s + '</svg>';
  }
  const moreTable = (head, rows) => `<details class="no-print"><summary>Show the numbers</summary><div class="scroll"><table><tr>${head.map(h => `<th scope="col">${h}</th>`).join('')}</tr>${rows.map(r => `<tr>${r.map(x => `<td>${x}</td>`).join('')}</tr>`).join('')}</table></div></details>`;

  function render() {
    const { wx, c, res, ev, post } = S, H = ev.watt.H, h1 = H[1], h10 = H[10], M = Plant.MODULES[c.module], net = h1.p50;
    $('res').hidden = false;
    $('banner').innerHTML = (S.example ? '<div class="msg warn">This is the example: a typical weather year for Greensboro, USA. Enter your coordinates to get your site\'s weather.</div>' : '') + wx.warnings.map(w => `<div class="msg warn">${esc(w)}</div>`).join('');
    $('banner').hidden = !$('banner').innerHTML;
    const kpi = (k, v, u, s, hero) => `<div class="kpi${hero ? ' hero' : ''}"><span class="k">${k}</span><span class="v">${v}<small>${u}</small></span><span class="s">${s}</span></div>`;
    const d = v => (v < 10 ? 2 : 1);
    $('kpis').innerHTML = kpi('P50, first year', f(net, d(net)), 'GWh', `${f(net * 100 / (c.acMW * 8.76), 1)}% CUF on AC`, true) + kpi('P90, 10-year average', f(h10.pv.P90, d(net)), 'GWh', `${f(100 * (1 - h10.pv.P90 / h10.p50), 1)}% below its P50`)
      + kpi('Specific yield', f(net * 1000 / c.dcMWp), 'kWh/kWp', `performance ratio ${f(100 * net / (c.dcMWp * res.avg.poa / 1000), 1)}%`) + kpi('Sun on the modules', f(res.avg.poa), 'kWh/m²', `${f(res.ghi)} horizontal × ${f(res.poaRatio, 3)}`);

    // losses, in LossStack's order and with LossStack's own numbers
    const sim = new Set(Handoff.SIM), steps = ev.loss.steps1.filter(x => !(x.L === 0 && !sim.has(x.id))), hiL = Math.max(...steps.map(x => x.L), 1), hiG = Math.max(...steps.map(x => -x.L), 0), span = hiL + hiG, z = 100 * hiG / span;
    $('lossNote').textContent = `${f(ev.loss.gross, d(net))} GWh falls on the modules at their rated efficiency. SAM's plant model leaves ${f(res.samGWh, d(net))} GWh, and availability, grid and the other starting values leave ${f(net, d(net))} GWh.${wx.perHour === 1 && res.losses.clipping > 0.5 ? ' Hourly weather hides short peaks, so clipping reads a little low; its uncertainty is widened for that.' : ''}`;
    $('loss').style.setProperty('--z', `${z}%`);
    $('loss').innerHTML = steps.map(x => {
      const g = x.L < 0, w = 100 * Math.abs(x.L) / span, own = ['soiling', 'lid', 'mismatch', 'dc_wiring', 'ac_loss'].includes(x.id), kind = !sim.has(x.id) ? 'starting value' : own ? 'your input' : 'simulated';
      const gwh = `${f(Math.abs(x.lost), 2)} GWh ${g ? 'gained' : 'lost'}`;
      return `<div class="ln">${esc(x.name)}</div><div class="lt" ${tip(`${x.name}: ${kind}\n${gwh}\nσ ${f(x.s, 1)} points`)}><div class="lb ${g ? 'g' : 'l'}${sim.has(x.id) ? '' : ' rest'}" style="left:${g ? z - w : z}%;width:${w}%"></div></div><div class="lv">${x.L < 0 ? '+' : x.L === 0 ? '' : '\u2212'}${f(Math.abs(x.L), 1)}%</div>`;
    }).join('');

    $('lgGain').hidden = !(hiG > 0);
    const life = Math.max(...Object.keys(H).map(Number)), Ns = [1, 10, life].filter((v, i, a) => a.indexOf(v) === i);
    $('pNote').textContent = `GWh a year from WattOdds' method, with your losses. One standard deviation is ${f(h1.sigma, 1)}% in a single year.`;
    $('ptab').innerHTML = `<tr><th scope="col">Average over</th>${['P50', 'P75', 'P90', 'P99'].map(p => `<th scope="col">${p}</th>`).join('')}</tr>` + Ns.map(N => `<tr><td>${N === 1 ? 'first year' : `${N} years`}</td>${['P50', 'P75', 'P90', 'P99'].map(p => `<td>${f(H[N].pv[p], d(net))}</td>`).join('')}</tr>`).join('');
    const top = ev.watt.contrib.slice().sort((a, b) => b.share - a.share).slice(0, 6), hi = top[0].share;
    $('drv').innerHTML = top.map(x => `<div>${esc(x.item.def.name)}</div><div class="t"><div class="b" style="width:${70 * x.share / hi}%"></div><span class="n">${f(100 * x.share)}%</span></div>`).join('');

    const mo = Plant.monthly(S.hours).map(v => v * c.dcMWp * post / 1000), mh = niceMax(Math.max(...mo)), tk = [0, mh / 2, mh], fm = v => f(v, mh < 2 ? 2 : (mh / 2) % 1 ? 1 : 0);
    columns($('month'), mo, MON.map(m => m[0]), mo.map((v, i) => `${MON[i]}: ${f(v, 2)} GWh`), { hi: mh, ticks: tk, fmt: fm, label: 'Net energy by month' });
    $('month').innerHTML += moreTable(['Month', 'GWh'], mo.map((v, i) => [MON[i], f(v, 2)]));
    $('yrPanel').hidden = res.n < 2; $('moPanel').classList.toggle('span', res.n < 2);
    if (res.n > 1) {
      const dv = res.years.map(y => 100 * (y.net / res.avg.net - 1)), m = Math.max(2, Math.ceil(Math.max(...dv.map(Math.abs)) / 2) * 2);
      $('yNote').textContent = `Each weather year against the ${res.n}-year mean. Standard deviation ${f(res.iavPct, 1)}%${res.n < Handoff.IAV_MIN_YEARS ? `, from too few years to use: WattOdds' own value stays until there are ${Handoff.IAV_MIN_YEARS}` : ''}.`;
      columns($('year'), dv, res.years.map(y => String(y.year).slice(2).padStart(3, '\u2019')), res.years.map((y, i) => `${y.year}: ${dv[i] >= 0 ? '+' : ''}${f(dv[i], 1)}%\n${f(y.net * c.dcMWp * post / 1000, 1)} GWh net\n${f(y.ghi)} kWh/m² horizontal`), { lo: -m, hi: m, ticks: [-m, -m / 2, 0, m / 2, m], fmt: v => `${v > 0 ? '+' : ''}${f(v, m < 4 ? 1 : 0)}%`, label: 'Energy of each weather year against the mean' });
      $('year').innerHTML += moreTable(['Year', 'GWh', 'against mean', 'GHI, kWh/m²'], res.years.map((y, i) => [y.year, f(y.net * c.dcMWp * post / 1000, 1), `${dv[i] >= 0 ? '+' : ''}${f(dv[i], 1)}%`, f(y.ghi)]));
    }
    const ha = c.dcMWp * 1000 * (M.area / M.watt * 1000) / c.gcr / 1e4;
    $('sNote').textContent = `${c.mount === 'tracker' ? 'DC/AC ratio' : 'Tilt'} against row spacing, on the typical year and scaled to the P50. At a ground cover ratio of ${f(c.gcr, 2)} the rows take about ${f(ha)} hectares, before roads and setbacks.`;
    if (!S.sweep) { $('heat').innerHTML = ''; $('sMetricBox').hidden = true; $('sweep').textContent = 'Run 25 designs'; }
    handState();
  }

  /* ---------- design comparison ---------- */
  async function sweep() {
    const g = gen, c = S.c, wx = S.wx, y = wx.years[S.rep], k = S.res.avg.net / S.runs[S.rep].net, pick = (a, lo, hi, dp) => [...new Set(a.map(v => +Math.min(hi, Math.max(lo, v)).toFixed(dp)))];
    const cols = pick([-0.1, -0.05, 0, 0.05, 0.1].map(v => c.gcr + v), 0.2, 0.8, 3), tracker = c.mount === 'tracker', rows = tracker ? pick([-0.2, -0.1, 0, 0.1, 0.2].map(v => c.dcac + v), 0.8, 2.5, 3) : pick([-10, -5, 0, 5, 10].map(v => c.tilt + v), 0, 60, 1);
    const total = rows.length * cols.length; let done = 0; $('sweep').disabled = true; $('sProg').hidden = false; $('sProg').querySelector('i').style.width = '0%';
    try {
      const v = await Promise.all(rows.map(r => Promise.all(cols.map(gcr => { const q = Plant.variant(c, tracker ? { dcac: r, gcr } : { tilt: r, gcr }); return Pool.run(q, wx, y).then(x => { if (g === gen) $('sProg').querySelector('i').style.width = `${100 * ++done / total}%`; return { gwh: q.dcMWp * x.net * k * S.post / 1000, spec: x.net * k * S.post, clip: 100 * (1 - x.ac / x.acUnclipped) }; }); }))));
      if (g === gen) { S.sweep = { rows, cols, v, tracker, at: [tracker ? c.dcac : c.tilt, c.gcr] }; heat(); }
    } catch (e) { if (!e.cancelled) $('heat').innerHTML = `<p class="note err">${esc(e.message)}</p>`; }
    $('sweep').disabled = false; $('sProg').hidden = true;
  }
  const lum = c => { const q = c.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * q[0] + 0.7152 * q[1] + 0.0722 * q[2]; };
  function heat() {
    const w = S.sweep; if (!w) return; const k = $('sMetric').value, all = w.v.flat().map(x => x[k]), lo = Math.min(...all), hi = Math.max(...all), css = getComputedStyle(document.documentElement), a = css.getPropertyValue('--h0').split(',').map(Number), b = css.getPropertyValue('--h1').split(',').map(Number), dp = k === 'spec' ? 0 : k === 'clip' ? 1 : hi < 10 ? 2 : 1;
    $('sMetricBox').hidden = false; $('sweep').textContent = 'Run again';
    $('heat').innerHTML = `<table class="heat"><tr><th scope="col">${w.tracker ? 'DC/AC' : 'Tilt'}</th>${w.cols.map(g => `<th scope="col">GCR ${f(g, 2)}</th>`).join('')}</tr>` + w.rows.map((r, i) => `<tr><th scope="row">${w.tracker ? f(r, 2) : `${f(r, r % 1 ? 1 : 0)}°`}</th>${w.cols.map((g, j) => {
      const x = w.v[i][j], t = hi > lo ? (x[k] - lo) / (hi - lo) : 0, col = a.map((p, q) => Math.round(p + (b[q] - p) * t)), L = lum(col), ink = (L + 0.05) / (lum([8, 18, 20]) + 0.05) > 1.05 / (L + 0.05) ? '#081214' : '#ffffff', me = Math.abs(r - w.at[0]) < 1e-3 && Math.abs(g - w.at[1]) < 1e-3;
      return `<td class="${me ? 'me' : ''}" style="background:rgb(${col});color:${ink}" data-tip="${esc(`${w.tracker ? `DC/AC ${f(r, 2)}` : `Tilt ${f(r)}°`}, GCR ${f(g, 2)}${me ? ' (your plant)' : ''}\n${f(x.gwh, 2)} GWh, ${f(x.spec)} kWh/kWp\n${f(x.clip, 1)}% clipped`)}">${f(x[k], dp)}</td>`;
    }).join('')}</tr>`).join('') + '</table><p class="note">The outlined cell is your plant.</p>';
  }

  /* ---------- weather ---------- */
  const coord = id => { const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*°?\s*([NSEW])?\s*$/i.exec($(id).value); if (!m) return null; const v = parseFloat(m[1].replace(',', '.')) * (/[SW]/i.test(m[2] || '') ? -1 : 1); return Math.abs(v) <= (id === 'lat' ? 66 : 180) ? v : null; };
  const wxNote = (t, bad) => { const n = $('wxNote'); if (!wxNote.html) wxNote.html = n.innerHTML; if (t) n.textContent = t; else { n.innerHTML = wxNote.html; if (host) n.textContent = 'NASA weather cannot be fetched inside this preview. Here, open a weather file instead.'; links(); } n.className = bad ? 'note err' : 'note'; };
  const links = () => { const a = coord('lat'), o = coord('lon'), p = $('pvgis'); if (p) p.href = a != null && o != null ? Weather.pvgisUrl(a, o) : 'https://re.jrc.ec.europa.eu/pvg_tools/en/#HR'; };
  function adopt(parsed, opts) {
    const wx = Weather.build(parsed, opts); S.parsed = parsed; S.opts = opts; S.wx = wx; S.example = !!parsed.example;
    if (!S.example) { S.lat = wx.lat; S.lon = wx.lon; $('lat').value = +wx.lat.toFixed(4); $('lon').value = +wx.lon.toFixed(4); }
    $('sat').value = String(S.sat == null ? Handoff.satDefault(wx.kind) : S.sat);
    wxCard(); fill(); links(); schedule(0);
  }
  function wxCard() {
    const w = S.wx, y = w.years.map(x => x.year), failed = (S.parsed.failed || []).map(x => x.year);
    $('wxCard').innerHTML = `<div class="card"><div class="nm">${esc(w.source)}</div><dl><dt>Place</dt><dd>${f(Math.abs(w.lat), 2)}°${w.lat >= 0 ? 'N' : 'S'} ${f(Math.abs(w.lon), 2)}°${w.lon >= 0 ? 'E' : 'W'}</dd><dt>Record</dt><dd>${w.typical ? 'typical year' : y.length > 1 ? `${y.length} y, ${y[0]}–${y[y.length - 1]}` : y[0]}</dd><dt>Time step</dt><dd>${w.step} min</dd><dt>Horizontal sun</dt><dd>${f(w.ghi)} kWh/m²</dd><dt>Mean air temperature</dt><dd>${f(sum(w.years.map(x => x.meanTemp)) / w.years.length, 1)} °C</dd><dt>Clock against the sun</dt><dd>${f(Math.abs(w.clockOffsetMin))} min ${w.clockOk ? 'off, fine' : 'off'}</dd></dl>`
      + [...(failed.length ? [`NASA did not return ${failed.join(', ')}.`] : []), ...w.notes].map(n => `<p class="note">${esc(n)}</p>`).join('') + (w.clockOk ? '' : `<p class="note err">${esc(w.warnings[0])}</p><button class="btn" type="button" id="align">Line it up with the sun</button>`) + '</div>';
    const a = $('align'); if (a) a.onclick = () => adopt(S.parsed, { ...S.opts, shiftMin: ((S.opts || {}).shiftMin || 0) - Math.round(w.clockOffsetMin) });
  }
  let job = null;
  async function getNasa() {
    const lat = coord('lat'), lon = coord('lon'), y0 = Math.round(+$('y0').value), y1 = Math.round(+$('y1').value);
    $('lat').parentNode.classList.toggle('bad', lat == null); $('lon').parentNode.classList.toggle('bad', lon == null);
    if (lat == null || lon == null) return wxNote('Enter the latitude (up to 66°) and longitude in decimal degrees, for example 9.17 and 77.87.', true);
    if (!(y0 >= 2001 && y1 >= y0 && y1 < now.getUTCFullYear())) return wxNote(`Choose whole years from 2001 to ${now.getUTCFullYear() - 1}.`, true);
    if (job) job.abort(); const me = job = new AbortController(), bar = $('wxProg').querySelector('i'); $('wxProg').hidden = false; bar.style.width = '2%'; $('nasa').disabled = true;
    wxNote(`Asking NASA POWER for ${y1 - y0 + 1} year${y1 > y0 ? 's' : ''}…`);
    try { adopt(await Weather.fetchNasa(lat, lon, y0, y1, { signal: me.signal, progress: (d, n) => { bar.style.width = `${100 * d / n}%`; wxNote(`NASA POWER: ${d} of ${n} years`); } }), {}); wxNote(''); }
    catch (e) { if (!me.signal.aborted) wxNote(`${e.message} Check the connection and try again, or open a weather file.`, true); }
    $('wxProg').hidden = true; $('nasa').disabled = false;
  }
  async function openFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      if (/^\s*\{/.test(text)) { let o = null; try { o = JSON.parse(text); } catch (e) { /* the weather reader says so */ } if (o && o.solaryield) return openProject(o); if (o && o.schema === 'wind-uncertainty/1') throw new Error('This project was not made here, so it has no plant settings to open.'); }
      const p = Weather.parse(text, file.name);
      try { adopt(p, {}); } catch (e) { if (e.need !== 'site' || coord('lat') == null || coord('lon') == null) { if (e.need === 'site') { S.waiting = p; } throw e; } adopt(p, { lat: coord('lat'), lon: coord('lon') }); }
      S.waiting = null; wxNote('');
    } catch (e) { wxNote(e.message, true); }
  }
  function openProject(o) {
    const d = Plant.defaults(), q = o.solaryield; Object.keys(d).forEach(k => { if (q.plant && q.plant[k] != null) S.cfg[k] = q.plant[k]; });
    S.name = (o.meta && o.meta.name) || ''; $('name').value = S.name; S.sat = Number.isInteger(q.sat) ? q.sat : null; $('sat').value = String(S.sat == null ? 2 : S.sat);
    const w = q.weather || {}; if (Number.isFinite(w.lat)) { $('lat').value = w.lat; $('lon').value = w.lon; } const ys = (w.years || []).filter(Number.isFinite); if (ys.length) { $('y0').value = ys[0]; $('y1').value = ys[ys.length - 1]; }
    fill(); save(); links(); wxNote(/NASA/.test(w.source || '') ? 'Plant opened. Press "Get free NASA weather" to load its weather again.' : `Plant opened. It was run on ${w.source || 'another file'}: open that weather file again to get the same result.`);
    schedule(0);
  }

  /* ---------- inputs ---------- */
  function fill() {
    const c = Plant.settle(S.cfg, S.wx ? S.wx.lat : S.lat == null ? 20 : S.lat);
    NUMS.forEach(k => [$(k), k === 'albedo' ? $('albedo2') : null].forEach(e => { if (e && document.activeElement !== e) e.value = +(+c[k]).toFixed(3); }));
    document.querySelectorAll('input[name=mount]').forEach(r => { r.checked = r.value === c.mount; }); $('modType').value = c.module;
    document.querySelectorAll('.fx').forEach(e => { e.hidden = c.mount !== 'fixed'; }); document.querySelectorAll('.tr').forEach(e => { e.hidden = c.mount === 'fixed'; });
    $('dcac').textContent = `DC/AC ratio ${f(c.dcac, 2)}`;
  }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ cfg: S.cfg, name: S.name, lat: $('lat').value, lon: $('lon').value, y0: $('y0').value, y1: $('y1').value })); } catch (e) { /* private window */ } };
  function restore() { try { const o = JSON.parse(localStorage.getItem(KEY) || 'null'); if (!o) return; Object.keys(Plant.defaults()).forEach(k => { if (o.cfg && k in o.cfg) S.cfg[k] = o.cfg[k]; }); S.name = o.name || ''; ['lat', 'lon', 'y0', 'y1'].forEach(k => { if (o[k]) $(k).value = o[k]; }); } catch (e) { /* start fresh */ } }

  /* ---------- hand-off ---------- */
  const suiteOn = () => !!(window.CRSuite && CRSuite.mode === 'shared');
  function handState() {
    const on = suiteOn(); $('toLS').hidden = $('toWO').hidden = !on; $('dlProj').className = on ? 'btn' : 'btn primary';
    $('handNote').innerHTML = on ? 'This makes a shared CodeRenewables project and opens it in a new tab. LossStack gets the gross energy and losses. WattOdds also gets the uncertainty choices and the hourly output for its battery stage.'
      : 'One file opens in both tools: in <a href="https://lossstack.coderenewables.com" target="_blank" rel="noopener">LossStack</a> choose "Load JSON files", in <a href="https://wattodds.coderenewables.com" target="_blank" rel="noopener">WattOdds</a> "Import project file". It carries the losses, the uncertainty choices and the hourly output for the battery stage.';
  }
  /* Inside a Claude artifact the page may not reach NASA, print or start a download by itself; Claude offers its own save. */
  const host = window.claude && typeof window.claude.use === 'function' ? window.claude : null; let hostSave = null;
  function hostStart() {
    if (!host) return;
    $('nasa').disabled = true; $('print').hidden = true; $('dlProj').disabled = $('dlHour').disabled = true;
    wxNote('NASA weather cannot be fetched inside this preview. It works when the page runs from your computer or site. Here, open a weather file instead.');
    host.use('downloads').then(d => { if (d) { hostSave = d; $('dlProj').disabled = $('dlHour').disabled = false; } }, () => { /* stays off */ });
  }
  function download(name, text, type) {
    if (hostSave) { hostSave.save({ filename: name, data: text }).catch(() => { /* the viewer said no */ }); return; }
     const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
  const fileName = (s, ext) => `${(S.proj.meta.name || 'solar').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 60)}-${s}.${ext}`;
  async function send(tool) {
    const win = window.open('', '_blank'), err = t => { $('handErr').textContent = t || ''; $('handErr').hidden = !t; }; err('');
    $('toLS').disabled = $('toWO').disabled = true;
    try {
      const sec = Handoff.suiteSections(S.proj); let p = null;
      // write again only into a project nobody has changed since this page made it
      if (S.sent) { try { const q = await CRSuite.open(S.sent.id), s = q && q.sections; if (s && s.lossstack && s.lossstack.rev === S.sent.ls && (!s.wattodds || s.wattodds.rev === S.sent.wo)) p = q; } catch (e) { /* removed: make a new one */ } }
      if (!p) p = await CRSuite.create({ name: S.proj.meta.name, tech: 'solar' }); else if (p.name !== S.proj.meta.name) await CRSuite.rename(p.id, S.proj.meta.name);
      const a = await CRSuite.write('lossstack', sec.lossstack); sec.wattodds.appliedFrom = { lossstack: a.sectionRev };
      const b = await CRSuite.write('wattodds', sec.wattodds); S.sent = { id: p.id, ls: a.sectionRev, wo: b.sectionRev };
      const url = CRSuite.toolUrl(tool, p.id); if (win) win.location = url; else err('The browser blocked the new tab. Allow pop-ups for this page, or download the project file.');
    } catch (e) { if (win) win.close(); err('The shared project could not be saved. Download the project file instead.'); }
    $('toLS').disabled = $('toWO').disabled = false;
  }
  function suiteLoad() {
    const h = location.hostname; if (!/(^|\.)coderenewables\.com$/.test(h) && h !== 'localhost' && h !== '127.0.0.1') return;
    const s = document.createElement('script'); s.src = 'https://coderenewables.com/suite/v1/suite.js'; s.onload = () => { if (window.CRSuite) CRSuite.ready.then(() => { if (S.proj) handState(); }); }; document.head.appendChild(s);
  }

  /* ---------- start ---------- */
  function exampleWeather() {
    const num = k => SAMPLE[k].split(',').map(Number), g = num('ghi'), n = num('dni'), h = num('dhi'), t = num('ta');
    return { kind: 'tmy3', example: true, source: 'Example: NREL typical year, Greensboro, USA', name: 'Example', lat: SAMPLE.lat, lon: SAMPLE.lon, elev: SAMPLE.elev, tz: SAMPLE.tz, label: 'end', typical: true, rows: g.map((v, i) => ({ t: Date.UTC(2001, 0, 1) + (i + 1) * 3600e3, ghi: v, dni: n[i], dhi: h[i], temp: t[i] / 10, wind: NaN })) };
  }
  function bind() {
    $('modType').innerHTML = Object.entries(Plant.MODULES).map(([k, m]) => `<option value="${k}">${esc(m.label)}</option>`).join('');
    $('sat').innerHTML = Handoff.SAT.map((l, i) => `<option value="${i}">${esc(l)}</option>`).join('');
    $('y0').value = S.y0; $('y1').value = S.y1; $('y0').max = $('y1').max = now.getUTCFullYear() - 1;
    restore(); $('name').value = S.name; fill(); links();
    NUMS.forEach(k => [$(k), k === 'albedo' ? $('albedo2') : null].forEach(e => { if (!e) return; e.addEventListener('input', () => { S.cfg[k] = e.value === '' ? null : +e.value; $('dcac').textContent = `DC/AC ratio ${f(Plant.settle(S.cfg, 0).dcac, 2)}`; save(); schedule(); }); e.addEventListener('change', () => { S.cfg[k] = e.value === '' ? null : Plant.settle(S.cfg, S.wx ? S.wx.lat : 20)[k]; e.blur(); fill(); save(); }); }));
    document.querySelectorAll('input[name=mount]').forEach(r => r.addEventListener('change', () => { Object.assign(S.cfg, { mount: r.value, gcr: null, tilt: null, azimuth: null }); fill(); save(); schedule(0); }));
    $('modType').addEventListener('change', e => { S.cfg.module = e.target.value; S.cfg.lid = null; fill(); save(); schedule(0); });
    $('sat').addEventListener('change', e => { S.sat = +e.target.value; finish(); });
    $('name').addEventListener('input', e => { S.name = e.target.value.trim(); save(); if (S.res) { clearTimeout(bind.t); bind.t = setTimeout(finish, 300); } });
    ['lat', 'lon', 'y0', 'y1'].forEach(k => $(k).addEventListener('input', () => { links(); save(); $(k).parentNode.classList.remove('bad'); }));
    ['lat', 'lon'].forEach(k => $(k).addEventListener('change', () => { if (S.waiting && coord('lat') != null && coord('lon') != null) { try { adopt(S.waiting, { lat: coord('lat'), lon: coord('lon') }); S.waiting = null; wxNote(''); } catch (e) { wxNote(e.message, true); } } }));
    $('nasa').onclick = getNasa; $('file').onchange = e => { openFile(e.target.files[0]); e.target.value = ''; };
    $('lic').onclick = () => { $('licText').textContent = $('notices').textContent; $('licBox').showModal(); }; $('licBox').addEventListener('click', e => { if (e.target === $('licBox')) $('licBox').close(); });
    $('sweep').onclick = sweep; $('sMetric').onchange = heat; $('print').onclick = () => window.print();
    $('toLS').onclick = () => send('lossstack'); $('toWO').onclick = () => send('wattodds');
    $('dlProj').onclick = () => download(fileName('project', 'json'), JSON.stringify(S.proj, null, 1), 'application/json');
    $('dlHour').onclick = () => download(fileName('hourly', 'csv'), Handoff.hourlyCsv(S.c, S.hours), 'text/csv');
    const T = $('tip'), show = (e, t) => { T.textContent = t.dataset.tip; T.hidden = false; const r = t.getBoundingClientRect(), x = e.clientX || r.left + r.width / 2, y = e.clientY || r.top, w = T.offsetWidth, h = T.offsetHeight; T.style.left = `${Math.max(6, Math.min(innerWidth - w - 6, x + 12))}px`; T.style.top = `${y - h - 12 < 6 ? y + 18 : y - h - 12}px`; };
    document.addEventListener('pointermove', e => { const t = e.target.closest && e.target.closest('[data-tip]'); if (t) show(e, t); else T.hidden = true; });
    document.addEventListener('pointerdown', e => { const t = e.target.closest && e.target.closest('[data-tip]'); if (t) show(e, t); else T.hidden = true; });
    document.addEventListener('focusin', e => { if (e.target.dataset && e.target.dataset.tip && e.target.matches(':focus-visible')) show({}, e.target); }); document.addEventListener('focusout', () => { T.hidden = true; });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', heat);
  }
  async function main() {
    bind(); suiteLoad(); hostStart(); adopt(exampleWeather(), {});
    try { const n = await Pool.start(); ready = true; window.SOLARYIELD = { S, Pool, workers: n }; recompute(); }
    catch (e) { status(e.message, 0, true); }
  }
  $('ssc').textContent = $('wasm').dataset.version; main();
})();
