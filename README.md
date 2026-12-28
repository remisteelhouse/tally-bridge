# TallyBridge

Upload a proforma invoice PDF, check what was matched, and post it to TallyPrime with one click.

```
Browser ──https──▶ Web app (hosted) ◀──wss── Connector (Tally PC) ──http :9000──▶ TallyPrime
                        │
                    PostgreSQL
```

The connector dials out to the web app, so the Tally computer needs no open port, fixed IP or VPN.

| Folder | What it is |
| --- | --- |
| `apps/web` | Next.js app and the WebSocket endpoint, in one Node process |
| `apps/connector` | TallyBridge for Windows: an Electron app with the PI list, WebSocket client and Tally XML |
| `packages/shared` | Invoice rules, matching, voucher building, message formats |

## Try it without Tally

Needs Node.js 22 and PostgreSQL.

1. `npm install`
2. Copy `apps/web/.env.example` to `apps/web/.env`; fill in `DATABASE_URL`, `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
3. In three terminals: `npm run dev`, `npm run dev:mock-tally`, `npm run dev:connector`.
4. Open http://localhost:3000, add a connector, and paste its token into the TallyBridge window.

## Host the web app

It needs one always-on Node process, because connectors stay connected. A small VPS, Railway, Render or Fly.io all work. Serverless hosting such as Vercel cuts long connections and doesn't run this server.

On a VPS with Docker, point your domain at it, then create `.env` next to `compose.yml`:

```
DOMAIN=bridge.example.com
DB_PASSWORD=<long random letters and digits>
ADMIN_EMAIL=you@example.com
ADMIN_PASSWORD=<10 characters or more>
GEMINI_API_KEY=
```

Run `docker compose up -d --build`. Tables are created and updated at start. Run a single copy of the app.

**Backups.** Everything, PDFs included, is in PostgreSQL: `docker compose exec -T db pg_dump -U tally -Fc tally_bridge > backup.dump`, daily, kept somewhere else.

## Set up the Tally computer

1. In TallyPrime: F1 (Help) → Settings → Connectivity → Client/Server configuration. Set *TallyPrime acts as* to **Both** and the port to **9000**, then restart Tally.
2. Download **TallyBridge** from the newest green run under *Actions* on GitHub and unzip it. Put `TallyBridge.exe` where it can stay, such as the desktop, and double-click it. There is nothing to install and no administrator rights are needed. It unpacks itself first, so it takes some seconds to open.
3. The file isn't signed, so Windows may say it "protected your PC" the first time: choose *More info*, then *Run anyway*. A code-signing certificate removes this.
4. In the web app: Connectors → Add connector. Paste the token in TallyBridge under Settings.

TallyBridge also opens with Windows; that can be switched off in Settings. Closing the window leaves it working next to the clock; right-click that icon to quit. To update, quit it and replace the file. Its settings and records are in `%LOCALAPPDATA%\TallyBridge`: keep them, because the records prevent duplicate vouchers.

If you used the earlier installer, quit TallyBridge and uninstall it from Windows Settings → Apps. The settings are kept for the portable app. If you used the even earlier PowerShell version, delete *TallyBridge Connector* in Task Scheduler and restart.

Then open Companies → Add company and choose the company from the list. Its name, GSTIN and state come from Tally, or from an uploaded invoice when Tally doesn't give the GSTIN. After its ledgers are read, the voucher type and sales ledgers are filled in where only one choice makes sense; check them once. Tally must be running with the company open whenever something is posted.

### First posts: use a copy of your company

Back up the company, restore it under another name, link to that, and post a few invoices. Compare each voucher with one typed by hand:

- totals, GST breakup and the party's outstanding bill
- HSN and GST rate on a **stock item created from the app** (Alt+G → the item → GST details)
- quantity units and godown
- that a second post of the same PI number is refused

## How it behaves

- **Reading.** The PDF's own text is read first; nothing leaves the server. Gemini is used only when the text doesn't add up or the PDF is a scan. On Gemini's free tier Google may use what you send to improve its products; leave `GEMINI_API_KEY` empty to never send anything.
- **Matching.** Picks are remembered per company after Tally accepts a voucher. New matches are marked *Suggested* and need a look; sizes must be identical to be suggested as a match.
- **Optional vouchers.** On by default: posted vouchers don't touch the books until regularised in Tally. Switch it off per company once you trust the results.
- **No duplicates.** Every posting has its own key, written to disk on the Tally computer before sending. After a crash, a timeout or a lost connection the connector looks in Tally before doing anything. A PI number already in Tally, typed by hand or not, is refused unless you confirm.
- **Pending and resolved.** TallyBridge lists every PI of its companies. *Pending* covers needs review, ready, sending and failed; *Resolved* means Tally has the voucher, optional ones included. PIs without a company yet show on every connector. Without internet it shows the last list it had.
- **Deleting.** Invoices, companies and connectors can be deleted; nothing in Tally changes. Deleting a company keeps its invoices unless you tick the box, and adding it again finds them. An invoice already in Tally can only be deleted by an administrator. Nothing on its way to Tally can be deleted.
- **Offline.** Postings wait up to 24 hours for the Tally computer and can be cancelled until it takes them.
- **Actual weights.** Edit quantity or rate before posting; amounts, GST and round off follow.

## Tests

`npm test` runs the unit tests. Set `TEST_DATABASE_URL` to an **empty, disposable** database to also run the PDF-to-Tally tests; they wipe it. GitHub also builds the Windows app on every push, runs it, and posts a voucher through it to a simulated Tally (`apps/connector/test/smoke.ts`).
