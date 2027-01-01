# <img src="src/icon.svg" width="30" alt=""> SolarYield

Concept-stage energy yield for a solar plant, in the browser. Real weather years run hour by hour through the photovoltaic model of SAM (System Advisor Model), and the result opens in LossStack and WattOdds.

One file, `dist/index.html`. No server, no accounts, no build step to use it. To run it, download that file and open it in a browser.

## What it does

1. **Weather.** Gets up to 25 years of hourly NASA POWER data for any point, or reads a file: PVGIS (hourly or typical year), NASA POWER, NSRDB, NREL TMY3, EPW, Solargis, SolarAnywhere, or any CSV with a date, a time, GHI and air temperature. Every file's clock is checked against the sun. Years with more than 3% of their steps missing are left out and named.
2. **Plant.** DC and AC capacity, single-axis tracker or fixed tilt, row spacing, four module types, soiling, wiring and cooling.
3. **Result.** P50 to P99, specific yield, CUF, performance ratio, every loss, months, year-to-year spread, and a 25-design comparison.
4. **Hand-off.** One project file that LossStack and WattOdds both open. On `*.coderenewables.com` the buttons create a shared suite project instead.

## Method

| Step | How |
| --- | --- |
| Long-term energy | Each weather year is simulated whole; the P50 is their mean. The year nearest the mean gives the months, the hourly file and the design comparison, scaled to the mean. |
| Year-to-year spread | Standard deviation of the simulated energy, from 10 years up. Below that, WattOdds' own value. |
| Diffuse light | From the file. From GHI and DNI, or the Erbs model, when it is missing; the page says so. |
| Tilted plane, shading, reflection, bifacial, modules, inverter, clipping | SAM's `pvsamv1`: Perez sky, self-shading, six-parameter module model, Sandia inverter model. |
| Cell temperature | PVsyst's formula, Uc 29 and Uv 0 to start, reproduced through SAM's NOCT formula (`cooling` in `src/plant.js`). |
| Modules | The CEC-listed module nearest the median of its group: n-type TOPCon, PERC, heterojunction, CdTe. |
| Plant size | Simulated as 40 central inverters of 2.5 MW and scaled, so DC/AC is right to about 0.01%. |
| Losses | Ratios of SAM's annual sums in order, so they multiply back to SAM's net exactly. The temperature loss comes from a second run with cells held at 25 °C. |
| Uncertainty | WattOdds' library and engine, unchanged. A simulated loss takes its σ from a line through WattOdds' own option values. |

**Not simulated**, so left at the tools' starting values and shown in grey: horizon shading, spectrum, auxiliary use, plant and grid availability, export line, curtailment, degradation.

**Limits.** NASA POWER irradiance is on a 1° grid, so it suits screening. Hourly data understates clipping. Flat ground, one plant type per run, no snow, no real layout or terrain. Not a substitute for a bankable assessment.

## Files

| Path | Job |
| --- | --- |
| `src/weather.js` | Readers, clock check, whole years |
| `src/plant.js` | SAM inputs, one-year run, losses, hourly output |
| `src/handoff.js` | The project file and the suite sections |
| `src/app.js`, `index.html`, `styles.css`, `worker.js` | The page |
| `engine/` | SAM's core compiled to WebAssembly, and `build.sh` that makes it |
| `vendor/` | WattOdds and LossStack engines, and SolarNudge's example year, copied unchanged |
| `build.js` | Puts it all into `dist/index.html` |

## Checks

```sh
node build.js
node tests/run.js                              # readers, plant, hand-off; no packages needed
node tests/browser.cjs                         # the page in Chrome; needs Playwright
node tests/suite.cjs HOME-PAGE LOSS-STACK RENEWABLES-UNCERTAINTY   # shared project, with the three real checkouts
node tools/dump-cases.js DIR && python tools/check_pysam.py DIR    # against desktop PySAM 8.0.0
```

`SUITE=folder node tests/run.js` also checks that the vendored engines match the checkouts in that folder. Copy them again when LossStack or WattOdds changes.

## Hosting

The site is a Cloudflare Worker without a script: it only serves `dist`. `wrangler.jsonc` holds its settings, including the address `solaryield.coderenewables.com`.

- **On every push to `main`:** in the Cloudflare dashboard, Workers & Pages > Create application > import this repository, keep the name `solar-concept-study`, leave the build command empty and use the deploy command `npx wrangler deploy`.
- **By hand:** `npx wrangler login` (once), then `npx wrangler deploy`.

The address matters: the shared project works only on `*.coderenewables.com`.

## Shared project

The suite protocol has no section for this tool, and v1 is frozen. So this page writes the `lossstack` and `wattodds` sections, only in a project it has just created. It writes to that project again only if neither section has changed since.

## Licence

Apache License 2.0, see `LICENSE`. The parts made by others keep their own licences, listed in `THIRD-PARTY-NOTICES.md`.
