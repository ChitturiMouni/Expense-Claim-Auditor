# Meridian Expense Claim Auditor
The app reads receipt images locally in the browser, then audits claims against the configured policy.

| Path | What it holds |
|---|---|
| `public/engine.js` | Policy rules P1–P12 and added rules |
| `public/data.js` | Company, all 30 employees, trips/projects, city tiers, and policy limits mapped from the supplied `Supr.xlsx` workbook |
| `public/app.js`, `index.html`, `style.css` | Interface |
| `public/i18n.js` | English and Romanized Hindi/Telugu interface strings |
| `public/receipt.js` | Receipt text parsing for English, Hindi, and Telugu OCR |
| `public/demo.js` | Twelve policy-edge-case demo claims |
| `api/server.py` | Same-origin API, SQLite persistence, accounts, sessions, workspace invitations, employee profiles, claims, receipt details, payments, and activity history |
| `api/data/` | Local SQLite database (created automatically; ignored by Git) |
| `test/` | Rule tests (`npm test`) |

## Run
- Run the rule tests: `npm test`.
- Start the app and API together: `npm start`, then open `http://127.0.0.1:8000`.
- Run backend API tests: `npm run test:api`.
- The first account creates a workspace. Use **Invite member** in the header to create a one-use invitation that expires after 24 hours; a teammate enters that code when creating an account.
- Accounts use server-side sessions and PBKDF2 password hashes. Workspace claim data is stored in SQLite and isolated by workspace. Existing localStorage claims are not automatically migrated.
- Employee profiles are stored in `employee_profiles`; claim and extracted receipt fields are stored in `expense_claims` and `expense_receipts`; reimbursement records are stored in `claim_payments`. Receipt images/PDF bytes are not uploaded or stored.
- The **Members** page lists signed-up accounts in the current workspace, including their email, access role, and account creation date. Employee profiles remain separately available in the Data page.
- The app language menu switches interface labels between English, Hindi written in Latin letters, and Telugu written in Latin letters. Receipt OCR continues to accept English, native Hindi/Telugu, and common Romanized Hindi/Telugu.
- Use **Get app QR** at the top of the page, including on the sign-in screen, to display a QR code for the current app address. Scan it with a phone camera, open the link, then use the mobile browser's **Install app** or **Add to Home Screen** option. The QR uses the current host; deploy to a public HTTPS domain before sharing it. A QR code does not install an APK automatically.
- The **Activity log** records claim amount/decision/payment changes and employee/policy edits with the signed-in actor, timestamp, and before/after values. Entries are written to the workspace-scoped `activity_log` SQLite table in the same transaction as the state update.
- It is a responsive, installable PWA with vertical navigation on desktop and phones: use the browser's **Install app** option on Android, or **Add to Home Screen** in iPhone Safari. The app shell can be cached for return visits; OCR language files need an initial internet connection.
- The first OCR run downloads Tesseract.js and English, Hindi, and Telugu language data from CDNs. Receipt images are processed in the browser and are not uploaded.
- Receipt parsing also recognizes common Romanized Hindi and Telugu labels/categories and amount words (for example, `Kul Rashi` and `Mottam`). This is phrase-based support, not general translation; keep receipt details available for review.
- In the Report tab, choose **Add 12 demo claims** to exercise policy checks, then use CSV export or Print / save PDF.
- The Report tab includes a monthly overview of review status, claim aging, category totals, employee totals, and policy exceptions.

## Deployment notes
This is a working local backend starter, not a production hosting setup. It uses SQLite and has no email verification, password recovery, or role-specific claim access; invited workspace members currently have the same claim/policy access. The local URL is not reachable from other phones or the public internet. To use it from any mobile network, deploy behind HTTPS with persistent SQLite storage, set `EXPENSE_SECURE_COOKIE=1`, configure database backups, and add role-based access and account recovery. Do not expose the development server directly to the public internet.

### GitHub updates

The app header includes **Check updates**. It compares the commit reported by Render (`RENDER_GIT_COMMIT`), Vercel (`VERCEL_GIT_COMMIT_SHA`), or `EXPENSE_GIT_COMMIT` with the latest commit on the `main` branch of this GitHub repository.

- Enable automatic Git deployments on Render or Vercel so pushing `main` updates the hosted app.
- Set `EXPENSE_GIT_COMMIT` explicitly for hosting platforms that do not expose a standard Git commit environment variable.
- The update check reports when the deployed host is behind GitHub. It does not pull or execute remote code inside a running server; deploy or pull the commit through the hosting platform first.

### Deploying on Render

The root `render.yaml` configures a Python web service with a persistent disk for the SQLite database. In Render, create a **Blueprint** from this GitHub repository and deploy the `render.yaml` configuration. The service uses Render's `PORT` environment variable, binds to `0.0.0.0`, stores the database at `/var/data/expense.sqlite3`, and enables secure session cookies. Persistent disks require a paid Render service plan. Configure regular backups for the disk/database before using the app with important data.

### Deploying on Vercel

The root `app.py` provides a FastAPI entrypoint for Vercel and serves the existing frontend and API. `vercel.json` includes the frontend files in the serverless function. Import this GitHub repository as a Vercel project, create a Neon project, and add its pooled connection string as the Vercel `DATABASE_URL` environment variable. Set `EXPENSE_SECURE_COOKIE=1` for Production and Preview before deploying. The database schema is initialized on the first request. Vercel deployments require Neon; the local SQLite database is not copied automatically, so existing accounts and claims need a separate migration before switching.

Receipt files are not uploaded or stored. OCR may be imperfect; review every extracted field before submitting. PDF OCR reads up to the first three pages.
