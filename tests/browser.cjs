/* End to end in Chrome: example, NASA weather (answers made up in NASA's format), files, designs, downloads.
   usage: node tests/browser.cjs [folder for screenshots]   Needs Playwright and Chrome. */
const fs = require('fs'), path = require('path'), http = require('http'), assert = require('assert');
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const H = require('./helpers.js'), shots = process.argv[2];
(async () => {
  const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html; charset=utf-8'); r.end(fs.readFileSync(path.join(H.root, 'dist/index.html'))); }).listen(0, '127.0.0.1'); await new Promise(z => srv.once('listening', z));
  const url = process.env.DISK ? `file://${path.join(H.root, 'dist/index.html')}` : `http://127.0.0.1:${srv.address().port}/`, b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await b.newContext({ viewport: { width: 1240, height: 900 }, acceptDownloads: true }), p = await ctx.newPage(), errs = [], asked = [];
  p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text())) errs.push(m.text()); });
  const fake = H.nasaFetcher();
  await ctx.route(u => !u.href.startsWith(url) && !u.href.startsWith('blob:') && !u.href.startsWith('data:'), async route => { const u = route.request().url(); asked.push(u); if (/power\.larc/.test(u)) { const r = await fake(u); return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify(await r.json()) }); } return route.abort(); });
  const idle = () => p.waitForFunction(() => window.SOLARYIELD && window.SOLARYIELD.S.res && !document.body.classList.contains('busy') && document.getElementById('status').hidden, null, { timeout: 120000 });
  const shot = async n => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await p.screenshot({ path: `${shots}/${n}.png`, fullPage: true }); } };
  const val = e => p.evaluate(e); const log = (...a) => console.log(...a);
  let t = Date.now(); await p.goto(url); await idle(); log('example ready', Date.now() - t, 'ms, workers', await val('SOLARYIELD.workers')); await shot('1-example');
  const ex = await val('({net:SOLARYIELD.S.res.samGWh, p50:SOLARYIELD.S.ev.watt.H[1].p50, ls:SOLARYIELD.S.ev.loss.net1})'); log(ex); assert(Math.abs(ex.p50 - ex.ls) < 1e-9);
  const kpis = () => p.$$eval('#kpis .kpi', a => a.map(x => x.innerText.replace(/\n/g, ' ')));
  const cuf = async () => assert((await kpis())[0].includes(`${(100 * await val('SOLARYIELD.S.ev.watt.H[1].p50 * 1000 / (SOLARYIELD.S.c.acMW * 8760)')).toFixed(1)}% CUF`), 'CUF'); await cuf(); log(await kpis());
  await p.fill('#lat', '9.17'); await p.fill('#lon', '77.87'); await p.fill('#name', 'Tuticorin 100 MW'); t = Date.now(); await p.click('#nasa'); await p.waitForFunction(() => !SOLARYIELD.S.example, null, { timeout: 60000 }); await idle(); log('20 years', Date.now() - t, 'ms');
  assert.equal(asked.filter(u => /power\.larc/.test(u)).length, 20); assert.equal(await val('SOLARYIELD.S.res.n'), 20); await shot('2-nasa');
  t = Date.now(); await p.click('#sweep'); await p.waitForSelector('.heat'); log('25 designs', Date.now() - t, 'ms');
  const same = await val('(()=>{const s=SOLARYIELD.S,w=s.sweep,i=w.rows.findIndex(r=>Math.abs(r-w.at[0])<1e-3),j=w.cols.findIndex(r=>Math.abs(r-w.at[1])<1e-3);return [w.v[i][j].gwh,s.ev.watt.H[1].p50]})()'); log('own cell against headline', same); assert(Math.abs(same[0] / same[1] - 1) < 1e-4); await shot('3-designs');
  await p.click('input[value=fixed]', { force: true }); await p.waitForFunction(() => SOLARYIELD.S.c.mount === 'fixed', null, { timeout: 60000 }); await idle(); log('fixed', await val('({tilt:SOLARYIELD.S.c.tilt,net:SOLARYIELD.S.res.samGWh})'));
  await p.fill('#dcMWp', '150'); await p.waitForFunction(() => SOLARYIELD.S.c.dcMWp === 150, null, { timeout: 60000 }); await idle(); assert.equal(await p.textContent('#dcac'), 'DC/AC ratio 1.50'); await cuf();
  const dl = async id => { const [d] = await Promise.all([p.waitForEvent('download'), p.click(id)]); const f = `/tmp/${d.suggestedFilename()}`; await d.saveAs(f); return f; };
  const proj = await dl('#dlProj'), hour = await dl('#dlHour'); log(proj, hour, fs.readFileSync(hour, 'utf8').split('\n').length);
  await p.setInputFiles('#file', proj); await p.waitForFunction(() => /Plant opened/.test(document.getElementById('wxNote').textContent)); await idle();
  for (const [name, file] of JSON.parse(process.env.FILES || '[]')) { await p.setInputFiles('#file', file); await p.waitForTimeout(300); await idle(); log(name, await p.textContent('#wxNote').then(x => x.slice(0, 90)), '|', (await p.innerText('#wxCard')).replace(/\n/g, ' ').slice(0, 260), '|', await val('SOLARYIELD.S.res.samGWh.toFixed(1)')); }
  await p.setInputFiles('#file', { name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') }); await p.waitForFunction(() => document.getElementById('wxNote').className.includes('err')); log('bad file:', await p.textContent('#wxNote'));
  await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(200); assert.equal(await val('document.documentElement.scrollWidth'), 390); await shot('4-phone');
  await p.emulateMedia({ colorScheme: 'dark' }); await p.setViewportSize({ width: 1240, height: 900 }); await shot('5-dark');
  log('requests to', [...new Set(asked.map(u => new URL(u).host))]); log('errors', errs); assert.equal(errs.length, 0); await b.close(); srv.close(); console.log('browser test passed');
})().catch(e => { console.error(e); process.exit(1); });
