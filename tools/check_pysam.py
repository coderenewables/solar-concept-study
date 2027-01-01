"""Runs the dumped cases in desktop PySAM and compares. Writes tests/expected.json.
usage: python tools/check_pysam.py FOLDER (needs NREL-PySAM 8.0.0)"""
import glob, json, sys
import PySAM.Pvsamv1 as pv
worst = 0; out = []
for f in sorted(glob.glob(sys.argv[1] + '/*.json')):
    d = json.load(open(f)); m = pv.new()
    for k, v in d['inputs'].items():
        try: m.value(k, v)
        except Exception as e: sys.exit(f'{f}: {k}: {e}')
    m.execute(0); h = d['here']; g = m.Outputs.gen; top = max(g)
    rel = {k: h[k] / getattr(m.Outputs, k) - 1 for k in ('annual_energy', 'annual_poa_nom', 'annual_dc_gross')}
    step = max(abs(a - b) for a, b in zip(g, h['gen'])) / top
    out.append({**{k: d[k] for k in ('name', 'lat', 'lon', 'cfg')}, 'annual_energy': m.Outputs.annual_energy})
    worst = max(worst, *(abs(x) for x in rel.values()))
    print(f"{f.split('/')[-1]:32s} {m.Outputs.annual_energy/1e6:10.4f} GWh  energy {rel['annual_energy']:+.1e}  POA {rel['annual_poa_nom']:+.1e}  DC {rel['annual_dc_gross']:+.1e}  worst step {step:.1e}")
json.dump({'source': 'NREL-PySAM 8.0.0', 'cases': out}, open('tests/expected.json', 'w'), indent=1)
print('largest relative difference', f'{worst:.1e}'); sys.exit(worst > 1e-4)
