/* Writes the exact SAM inputs the app builds for a few plants, with this engine's answers. tools/check_pysam.py runs them in
   desktop PySAM and writes tests/expected.json. usage: node tools/dump-cases.js FOLDER */
const fs = require('fs'), H = require('../tests/helpers.js'), W = require('../src/weather.js'), P = require('../src/plant.js');
const IN = [9.17, 77.87], CL = [-23.5, -69.2];
const cases = [['india_tracker', IN, { dcMWp: 140 }], ['india_fixed', IN, { mount: 'fixed', gcr: 0.6 }], ['india_cdte_fixed', IN, { mount: 'fixed', module: 'cdte' }], ['chile_tracker_perc', CL, { module: 'perc', gcr: 0.45 }], ['chile_fixed_hjt', CL, { mount: 'fixed', module: 'hjt', dcMWp: 110 }]];
(async () => {
  const S = await H.engine(), out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
  for (const [name, [lat, lon], cfg] of cases) {
    const w = W.build(W.parse(JSON.stringify(H.fakeNasa(lat, lon, 2020)))), q = P.samInputs(P.settle(cfg, lat), w, w.years[0]), r = S.run(q.inputs, ['annual_energy', 'annual_poa_nom', 'annual_dc_gross'], ['gen']);
    fs.writeFileSync(`${out}/${name}.json`, JSON.stringify({ name, lat, lon, cfg, inputs: q.inputs, here: r }, (k, v) => (ArrayBuffer.isView(v) ? Array.from(v) : v)));
  }
})();
