/* solar-concept-study: a small wrapper around SAM's photovoltaic model compiled to WebAssembly.
   One call = one weather year in, totals and time series out. No DOM: runs in a worker, a page or Node. */
const Sam = (() => {
  'use strict';
  let M = null;
  /* wasm: the compiled binary (ArrayBuffer) or a WebAssembly.Module shared between workers. */
  async function init(factory, wasm) {
    if (!M) {
      const o = { print() {}, printErr() {} }; // SAM writes progress and notices; errors come back through the log
      if (wasm instanceof WebAssembly.Module) o.instantiateWasm = (imports, done) => { WebAssembly.instantiate(wasm, imports).then(i => done(i, wasm)); return {}; };
      else if (wasm) o.wasmBinary = wasm;
      M = await factory(o);
    }
    return M.ccall('ssc_version', 'number', [], []);
  }
  /* inputs: a flat object of pvsamv1 inputs. numbers / arrays: names of outputs to read back. */
  function run(inputs, numbers, arrays) {
    if (!M) throw new Error('The SAM engine is not loaded.');
    const js = M.stringToNewUTF8(JSON.stringify(inputs, (k, v) => (ArrayBuffer.isView(v) ? Array.from(v) : v)));
    const d = M.ccall('json_to_ssc_data', 'number', ['number'], [js]); M._free(js);
    const m = M.ccall('ssc_module_create', 'number', ['string'], ['pvsamv1']);
    const p = M._malloc(8);
    try {
      if (!M.ccall('ssc_module_exec', 'number', ['number', 'number'], [m, d])) {
        const log = [];
        for (let i = 0; i < 50; i++) {
          const s = M.ccall('ssc_module_log', 'string', ['number', 'number', 'number', 'number'], [m, i, p, p + 4]);
          if (!s) break;
          if (M.getValue(p, 'i32') === 3) log.push(s); // 3 = error
        }
        throw new Error('SAM stopped: ' + (log.join(' ') || 'no reason given'));
      }
      const out = {};
      for (const n of numbers) out[n] = M.ccall('ssc_data_get_number', 'number', ['number', 'string', 'number'], [d, n, p]) ? M.getValue(p, 'double') : NaN;
      for (const n of arrays || []) {
        const a = M.ccall('ssc_data_get_array', 'number', ['number', 'string', 'number'], [d, n, p]);
        out[n] = a ? Float64Array.from(M.HEAPF64.subarray(a >> 3, (a >> 3) + M.getValue(p, 'i32'))) : null;
      }
      return out;
    } finally { M._free(p); M.ccall('ssc_module_free', null, ['number'], [m]); M.ccall('ssc_data_free', null, ['number'], [d]); }
  }
  return { init, run };
})();
if (typeof module !== 'undefined') module.exports = Sam;
