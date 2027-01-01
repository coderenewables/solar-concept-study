#!/usr/bin/env node
/* Puts everything into one file: dist/index.html. usage: node build.js */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const at = p => path.join(__dirname, p), read = p => fs.readFileSync(at(p), 'utf8');
const safe = (p, s) => { if (/<\/script|<!--/i.test(s)) throw new Error(`${p} holds a tag that would end the script block`); return s; };
const SSC = 'ssc 308, SAM 2026.7.3';
const js = (id, p, type) => `<script id="${id}"${type ? ` type="${type}"` : ''}>\n${safe(p, read(p))}\n</script>`;
const parts = [
  `<script id="wasm" type="application/octet-stream" data-version="${SSC}">${zlib.gzipSync(fs.readFileSync(at('engine/sam_pv.wasm')), { level: 9 }).toString('base64')}</script>`,
  js('js-engine', 'engine/sam_pv.js', 'text/plain'), js('js-worker', 'src/worker.js', 'text/plain'),
  `<script id="notices" type="text/plain">\n${safe('notices', read('THIRD-PARTY-NOTICES.md').replace(/\*\*|`|^# /gm, '') + ['SAM-ssc', 'Emscripten'].map(n => `\n\n==== ${n} ====\n\n${read(`notices/${n}.txt`)}`).join(''))}\n</script>`,
  js('js-lib', 'vendor/wattodds/library.js'), js('js-eng', 'vendor/wattodds/engine.js'), js('js-unc', 'vendor/lossstack/uncertainty.js'), js('js-items', 'vendor/lossstack/wattodds-items.js'), js('js-ls', 'vendor/lossstack/engine.js'),
  js('js-sample', 'vendor/solarnudge-sample.js'), js('js-weather', 'src/weather.js'), js('js-sam', 'src/sam.js'), js('js-presets', 'src/presets.js'), js('js-plant', 'src/plant.js'), js('js-handoff', 'src/handoff.js'), js('js-app', 'src/app.js'),
];
const html = read('src/index.html').replace('/*STYLES*/', () => read('src/styles.css')).replace('<!--SCRIPTS-->', () => parts.join('\n'));
fs.mkdirSync(at('dist'), { recursive: true }); fs.writeFileSync(at('dist/index.html'), html); fs.copyFileSync(at('src/_headers'), at('dist/_headers'));
console.log(`dist/index.html ${(html.length / 1e6).toFixed(2)} MB`);
