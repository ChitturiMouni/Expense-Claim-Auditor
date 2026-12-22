# Meridian Expense Claim Auditor
The app reads receipt images locally in the browser, then audits claims against the configured policy.

| Path | What it holds |
|---|---|
| `public/engine.js` | Policy rules P1–P12 and added rules |
| `public/data.js` | Company, all 30 employees, trips/projects, city tiers, and policy limits mapped from the supplied `Supr.xlsx` workbook |
| `public/app.js`, `index.html`, `style.css` | Interface |
| `public/receipt.js` | Receipt text parsing for English, Hindi, and Telugu OCR |
| `public/demo.js` | Twelve policy-edge-case demo claims |
| `test/` | Rule tests (`npm test`) |

## Run
- Run the rule tests: `npm test`.
- Start locally: `py -m http.server 8000 --directory public`, then open `http://localhost:8000`.
- Install it as an app from the browser’s install option when available. It includes a web app manifest and caches the app shell for return visits; OCR language data still requires an initial internet connection.
- No API key or account is required by the app.
- The first OCR run downloads Tesseract.js and English, Hindi, and Telugu language data from CDNs. Receipt images are processed in the browser and are not uploaded.
- In the Report tab, choose **Add 12 demo claims** to exercise policy checks, then use CSV export or Print / save PDF.
- The Report tab includes a monthly overview of review status, claim aging, category totals, employee totals, and policy exceptions.

## Limits
Claims are saved in each browser (localStorage), not a shared database. Receipt files are not uploaded or stored. OCR may be imperfect; review every extracted field before submitting. PDF OCR reads up to the first three pages.
