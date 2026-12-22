# Meridian Expense Claim Auditor
The app reads receipt images locally in the browser, then audits claims against the configured policy.

| Path | What it holds |
|---|---|
| `public/engine.js` | Policy rules P1–P12 and added rules |
| `public/data.js` | Company, all 30 employees, trips/projects, city tiers, and policy limits mapped from the supplied `Supr.xlsx` workbook |
| `public/app.js`, `index.html`, `style.css` | Interface |
| `public/receipt.js` | Receipt text parsing for English, Hindi, and Telugu OCR |
| `public/demo.js` | Twelve policy-edge-case demo claims |
| `api/server.py` | Same-origin API, SQLite persistence, accounts, sessions, and workspace invitations |
| `api/data/` | Local SQLite database (created automatically; ignored by Git) |
| `test/` | Rule tests (`npm test`) |

## Run
- Run the rule tests: `npm test`.
- Start the app and API together: `npm start`, then open `http://127.0.0.1:8000`.
- Run backend API tests: `npm run test:api`.
- The first account creates a workspace. Use **Invite member** in the header to create a one-use invitation that expires after 24 hours; a teammate enters that code when creating an account.
- Accounts use server-side sessions and PBKDF2 password hashes. Workspace claim data is stored in SQLite and isolated by workspace. Existing localStorage claims are not automatically migrated.
- Install it as an app from the browser’s install option when available. It includes a web app manifest and caches the app shell for return visits; OCR language data still requires an initial internet connection.
- The first OCR run downloads Tesseract.js and English, Hindi, and Telugu language data from CDNs. Receipt images are processed in the browser and are not uploaded.
- In the Report tab, choose **Add 12 demo claims** to exercise policy checks, then use CSV export or Print / save PDF.
- The Report tab includes a monthly overview of review status, claim aging, category totals, employee totals, and policy exceptions.

## Deployment notes
This is a working local backend starter, not a production hosting setup. It uses SQLite, has no email verification or password reset flow, and invited workspace members currently have the same claim/policy access. Before selling or hosting it for clients, deploy behind HTTPS, set `EXPENSE_SECURE_COOKIE=1`, configure backups and database operations, and add role-based access, account recovery, and audit history. Do not expose the development server directly to the public internet.

Receipt files are not uploaded or stored. OCR may be imperfect; review every extracted field before submitting. PDF OCR reads up to the first three pages.
