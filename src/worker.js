/* Runs in each worker: one SAM engine, one weather year at a time. */
self.onmessage = async e => {
  const m = e.data;
  if (m.module) { try { await Sam.init(createSamPv, m.module); self.postMessage({ ready: true }); } catch (x) { self.postMessage({ ready: false, error: String(x && x.message || x) }); } return; }
  try { const r = Plant.runYear(Sam, m.c, m.wx, m.y, m.opt); self.postMessage({ id: m.id, r }, r.gen ? [r.gen.buffer] : []); }
  catch (x) { self.postMessage({ id: m.id, error: String(x && x.message || x) }); }
};
