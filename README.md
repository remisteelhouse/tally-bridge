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
| `apps/connector` | Express setup page, WebSocket client and Tally XML |
| `packages/shared` | Invoice rules, matching, voucher building, message formats |

## Try it without Tally

Needs Node.js 22 and PostgreSQL.

1. `npm install`
2. Copy `apps/web/.env.example` to `apps/web/.env`; fill in `DATABASE_URL`, `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
3. In three terminals: `npm run dev`, `npm run dev:mock-tally`, `npm run dev:connector`.
4. Open http://localhost:3000 for the app and http://localhost:4010 for the connector.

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
2. Install Node.js 22 or newer from nodejs.org.
3. Run `npm run build -w @tally-bridge/connector` and copy `apps/connector/dist` to that computer.
4. In PowerShell as administrator, in that folder: `powershell -ExecutionPolicy Bypass -File install.ps1`
5. In the web app: Connectors → Add connector. Paste the token at http://localhost:4010 on the Tally computer.

Then add each company under Companies, link it to its company in Tally, and choose its voucher type and sales ledgers. Tally must be running with the company open whenever something is posted.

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
- **Offline.** Postings wait up to 24 hours for the Tally computer and can be cancelled until it takes them.
- **Actual weights.** Edit quantity or rate before posting; amounts, GST and round off follow.

## Tests

`npm test` runs the unit tests. Set `TEST_DATABASE_URL` to an **empty, disposable** database to also run the PDF-to-Tally tests; they wipe it.
