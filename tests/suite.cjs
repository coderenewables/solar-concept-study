/* The shared project, end to end, with the real LossStack, WattOdds and suite pages.
   usage: node tests/suite.cjs <home-page> <loss-stack> <renewables-uncertainty> [screenshots]   (three checkouts) */
const fs = require('fs'), path = require('path'), http = require('http'), assert = require('assert');
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright'); const H = require('./helpers.js');
const [home, ls, wo, shots] = process.argv.slice(2).map(p => path.resolve(p));
const serve = dir => new Promise(ok => { const s = http.createServer((q, r) => { const f = path.join(dir, decodeURIComponent(new URL(q.url, 'http://x').pathname)); fs.readFile(f, (e, b) => { if (e) { r.statusCode = 404; return r.end(); } r.setHeader('content-type', f.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8'); r.end(b); }); }).listen(0, 'localhost', () => ok({ s, u: `http://localhost:${s.address().port}` })); });
(async () => {
  const A = await serve(path.join(H.root, 'dist')), B = await serve(ls), C = await serve(path.join(wo, 'dist'));
  const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] }), ctx = await b.newContext({ viewport: { width: 1300, height: 950 } }), errs = [];
  await ctx.addInitScript(t => { window.CR_SUITE_TOOLS = t; }, { lossstack: `${B.u}/index.html`, wattodds: `${C.u}/wind-energy-uncertainty.html` });
  await ctx.route(/^https?:\/\/(?!localhost)/, r => { const u = new URL(r.request().url()); if (u.host === 'coderenewables.com' && u.pathname.startsWith('/suite/v1/')) { const f = path.join(home, u.pathname); return r.fulfill({ status: 200, contentType: f.endsWith('.js') ? 'application/javascript' : 'text/html', body: fs.readFileSync(f) }); } return r.fulfill({ status: 200, body: '' }); });
  ctx.on('page', p => p.on('pageerror', e => errs.push(`${p.url()}: ${e.message}`)));
  const p = await ctx.newPage(); await p.goto(`${A.u}/index.html`);
  await p.waitForFunction(() => window.SOLARYIELD && SOLARYIELD.S.res && !document.getElementById('toLS').hidden, null, { timeout: 60000 });
  const here = await p.evaluate(() => { const s = SOLARYIELD.S; return { net: s.ev.loss.net1, gross: s.ev.loss.gross, p50: s.ev.watt.H[1].p50, p90: s.ev.watt.H[10].pv.P90, sigma: s.ev.watt.H[1].sigma }; }); console.log('here', here);
  const go = async id => { const [q] = await Promise.all([ctx.waitForEvent('page'), p.click(id)]); await q.waitForURL(/project=/, { timeout: 15000 }); await q.waitForTimeout(3500); return q; };
  const l = await go('#toLS'); const inLS = await l.evaluate(async () => { const q = await CRSuite.current(); return { name: q.name, text: document.querySelector('.kpis, .results, main, .wrap').innerText }; }); console.log('LossStack page', inLS.name, '|', inLS.text.replace(/\s+/g, ' ').slice(0, 260));
  assert(inLS.text.includes(here.net.toFixed(1)) && inLS.text.includes(here.gross.toFixed(1)), 'LossStack shows the same gross and net'); if (shots) { fs.mkdirSync(shots, { recursive: true }); await l.screenshot({ path: `${shots}/lossstack.png` }); }
  const n1 = await p.evaluate(async () => Object.keys((await CRSuite.list()).projects).length);
  const w = await go('#toWO'); const wp = await w.evaluate(async () => { const q = await CRSuite.current(); return { name: q.name, sec: q.sections.wattodds.value, rev: q.sections.wattodds.rev }; });
  const text = await w.evaluate(() => document.body.innerText); if (shots) await w.screenshot({ path: `${shots}/wattodds.png` });
  const n2 = await p.evaluate(async () => Object.keys((await CRSuite.list()).projects).length); console.log('projects', n1, n2, 'WattOdds section', wp.name, wp.sec.summary, 'profile', wp.sec.project.supply.profile.name);
  assert(Math.abs(wp.sec.summary.p50GWh - here.p50) < 1e-9); assert(text.includes(here.p50.toFixed(1)) || text.includes(here.p90.toFixed(1)), 'WattOdds shows the same P50 or P90'); console.log('WattOdds page shows P50', text.includes(here.p50.toFixed(1)), 'P90 (10 y)', text.includes(here.p90.toFixed(1)));
  assert(!/LossStack has new losses/.test(text), 'no false offer'); assert.equal(n1, n2, 'the second send used the same project');
  // change something in LossStack, then send again: the user's own work must survive
  await l.evaluate(async () => { const v = (await CRSuite.current()).sections.lossstack.value; v.state.items.av_grid = { mode: 'entered', choice: 0, entered: { L: 4, s: 1, iav: 0 } }; await CRSuite.write('lossstack', v); }); await l.waitForTimeout(1500);
  const x = await go('#toLS'); const n3 = await p.evaluate(async () => Object.keys((await CRSuite.list()).projects).length); console.log('after a change in LossStack, projects', n3); assert.equal(n3, n2 + 1); await x.close();
  console.log('errors', errs); assert.equal(errs.length, 0); await b.close(); [A, B, C].forEach(z => z.s.close()); console.log('suite test passed');
})().catch(e => { console.error(e); process.exit(1); });
