import { companySettingsSchema, type Mapping } from "@tally-bridge/shared";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Bridge } from "../../connector/src/bridge";
import { ConfigStore } from "../../connector/src/config";
import { Journal } from "../../connector/src/journal";
import { MockTally } from "../../connector/test/mock-tally";

// Needs an empty database: TEST_DATABASE_URL=postgres://… npm test. Everything in it is deleted.
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const { db, closeDb, users, companies, connectors, invoices, jobs, masters } = await import("@/db");
const { sha256 } = await import("@/lib/auth");
const lib = await import("@/lib/invoices");
const { sweep, enqueueSync } = await import("@/lib/jobs");
const co = await import("@/lib/companies");
const { Hub } = await import("@/server/hub");

describe.skipIf(!url)("from PDF to Tally", () => {
  const tally = new MockTally(), hub = new Hub(), token = "t".repeat(43), dir = mkdtempSync(join(tmpdir(), "tb-"));
  const user = { id: "", name: "Op", email: "op@example.com", role: "operator" as const };
  let server: Server, port = 0, tallyPort = 0, companyId = "", connectorId = "", bridge: Bridge;
  const start = (d = dir) => {
    const config = new ConfigStore(d);
    config.save({ serverUrl: `http://localhost:${port}`, token, tallyPort });
    const b = new Bridge(config, new Journal(d)); b.start(); return b;
  };
  const pdf = (name: string, change?: [string, string]) => {
    let bytes = readFileSync(new URL(`./fixtures/${name}.pdf`, import.meta.url));
    // A trailing comment makes it another file with the same content.
    if (change) bytes = Buffer.concat([bytes, Buffer.from(`\n%${change.join("")}`)]);
    return new File([bytes], `${name}.pdf`, { type: "application/pdf" });
  };
  const status = async (id: string) => (await lib.getInvoice(id)).status;
  const until = (id: string, s: string) => vi.waitFor(async () => expect(await status(id)).toBe(s), { timeout: 8000, interval: 50 });
  const guid = async (name: string) => (await db.select({ g: masters.guid }).from(masters).where(sql`${masters.data}->>'name' = ${name}`))[0]!.g;
  const post = async (id: string, o: object = {}) => lib.postInvoice(id, { version: (await lib.getInvoice(id)).version, confirm: true, allowDuplicate: false, ...o }, user);
  const rename = async (id: string, piNumber: string) => { const i = await lib.getInvoice(id); await lib.saveInvoice(id, i.version, { data: { ...i.data, piNumber } }, user); };

  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await db.execute(sql`drop schema public cascade`); await db.execute(sql`create schema public`); await db.execute(sql`drop schema if exists drizzle cascade`);
    await migrate(db, { migrationsFolder: new URL("../drizzle", import.meta.url).pathname });
    tallyPort = await tally.listen();
    server = createServer(); server.on("upgrade", (q, s, h) => void hub.upgrade(q, s, h));
    port = await new Promise((r) => server.listen(0, () => r((server.address() as { port: number }).port))); hub.start();
    user.id = (await db.insert(users).values({ ...user, id: undefined, passwordHash: "x" }).returning())[0]!.id;
    connectorId = (await db.insert(connectors).values({ name: "PC", tokenHash: sha256(token) }).returning())[0]!.id;
    companyId = (await db.insert(companies).values({ name: "Acme Steel Centre", gstin: "24AAPFU0939F1Z1", stateCode: "24", connectorId, tallyName: "Raymond Steel Centre", settings: companySettingsSchema.parse({}) }).returning())[0]!.id;
    bridge = start();
    await enqueueSync({ id: companyId, connectorId, tallyName: "Raymond Steel Centre", tallyGuid: null });
    await vi.waitFor(async () => expect((await db.select().from(companies))[0]!.mastersSyncedAt).not.toBeNull(), { timeout: 8000 });
    await db.update(companies).set({ settings: companySettingsSchema.parse({ voucherTypeGuid: await guid("Sales"), salesInterGuid: await guid("Sales GST Interstate") }) });
  }, 30_000);
  afterAll(async () => { await bridge?.stop(); await hub.stop(); server?.closeAllConnections(); server?.close(); await tally.close(); await closeDb(); });

  let first = "";
  it("finds the company, says what is missing, and refuses to post until it's there", async () => {
    first = (await lib.uploadInvoice(pdf("igst"), user)).id;
    const d = await lib.invoiceDetail(first);
    expect(d.companyId).toBe(companyId);
    expect(d.origins["lines.0"]).toBe("guess");
    expect(d.issues.filter((i) => i.severity === "error").map((i) => i.path).sort()).toEqual(["lines.1", "lines.2", "party"]);
    await expect(post(first)).rejects.toMatchObject({ code: "INCOMPLETE" });
  });
  it("treats the same file as the same invoice", async () => expect(await lib.uploadInvoice(pdf("igst"), user)).toEqual({ id: first, existing: true }));
  it("posts once however often the button is pressed", async () => {
    const i = await lib.getInvoice(first);
    const mapping: Mapping = { ...i.mapping, party: await guid("Shree Engineering & Co"), lines: { l2: await guid('MS Pipe 4" NB'), l3: await guid("SS Plate") } };
    await lib.saveInvoice(first, i.version, { mapping }, user);
    await expect(post(first, { confirm: false })).rejects.toMatchObject({ code: "UNCONFIRMED" });
    const results = await Promise.allSettled([post(first), post(first), post(first)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await until(first, "posted");
    expect(tally.company().vouchers).toHaveLength(1);
    expect(tally.company().vouchers[0]).toMatchObject({ ref: "ASC/PI/2026-27/001", party: "Shree Engineering & Co", optional: true });
    await expect(post(first)).rejects.toMatchObject({ code: "LOCKED" });
  });
  let second = "";
  it("blocks another file with the same PI number, then remembers every choice", async () => {
    second = (await lib.uploadInvoice(pdf("igst", ["copy", "2"]), user)).id;
    expect(await status(second)).toBe("ready");
    await expect(post(second, { confirm: false })).rejects.toMatchObject({ code: "DUPLICATE" });
    await rename(second, "ASC/PI/2026-27/101");
    await post(second, { confirm: false });
    await until(second, "posted");
  });
  it("refuses an edit made on top of an old version", async () => {
    const id = (await lib.uploadInvoice(pdf("igst", ["copy", "3"]), user)).id;
    const { version, data } = await lib.getInvoice(id);
    await lib.saveInvoice(id, version, { data: { ...data, piNumber: "ASC/PI/2026-27/102" } }, user);
    await expect(lib.saveInvoice(id, version, { data }, user)).rejects.toMatchObject({ code: "STALE" });
    // Tally dies right after saving; the voucher must still be found, not repeated.
    const before = tally.company().vouchers.length;
    tally.fault = "drop-after-save";
    await post(id); await until(id, "posted");
    expect((await lib.getInvoice(id)).tally).toMatchObject({ recovered: true });
    expect(tally.company().vouchers).toHaveLength(before + 1);
  });
  it("shows Tally's refusal and lets the person try again", async () => {
    const id = (await lib.uploadInvoice(pdf("igst", ["copy", "4"]), user)).id;
    await rename(id, "ASC/PI/2026-27/103");
    const party = tally.company().ledgers.pop()!;
    await post(id); await until(id, "failed");
    expect((await lib.getInvoice(id)).postError).toMatchObject({ code: "MASTER_MISSING", message: expect.stringContaining(party.name) });
    tally.company().ledgers.push(party);
    await post(id); await until(id, "posted");
  });
  it("waits while the Tally computer is off, can be cancelled, and goes out when it returns", async () => {
    await bridge.stop();
    const id = (await lib.uploadInvoice(pdf("igst", ["copy", "5"]), user)).id;
    await rename(id, "ASC/PI/2026-27/104");
    await post(id); expect(await status(id)).toBe("posting");
    await lib.cancelPosting(id, user); expect(await status(id)).toBe("ready");
    await post(id);
    bridge = start(); await until(id, "posted");
  });
  it("offers a job again after the line dropped with the answer on its way", async () => {
    const id = (await lib.uploadInvoice(pdf("igst", ["copy", "6"]), user)).id;
    await rename(id, "ASC/PI/2026-27/105");
    const before = tally.company().vouchers.length;
    await bridge.stop();
    await post(id);
    // As if it had been handed over before the crash.
    await db.update(jobs).set({ status: "sent", sentAt: new Date(), attempts: 1 }).where(eq(jobs.invoiceId, id));
    await expect(lib.cancelPosting(id, user)).rejects.toMatchObject({ code: "LOCKED" });
    bridge = start(); await until(id, "posted");
    expect(tally.company().vouchers).toHaveLength(before + 1);
  });
  it("gives up on a job after a day, and says nothing was sent", async () => {
    await bridge.stop();
    const id = (await lib.uploadInvoice(pdf("igst", ["copy", "7"]), user)).id;
    await rename(id, "ASC/PI/2026-27/106"); await post(id);
    await db.update(jobs).set({ expiresAt: new Date(0) }).where(eq(jobs.invoiceId, id));
    await sweep();
    expect(await lib.getInvoice(id)).toMatchObject({ status: "failed", postError: { code: "EXPIRED" } });
    bridge = start(); await vi.waitFor(() => expect(bridge.link.state).toBe("online"), { timeout: 8000 });
  });
  it("turns away a second computer using the same token, and a wrong token", async () => {
    const copy = start(mkdtempSync(join(tmpdir(), "tb-")));
    await vi.waitFor(() => expect(copy.link.detail).toMatch(/Another computer/), { timeout: 5000 });
    await copy.stop();
    expect(bridge.link.state).toBe("online");
    const bad = new ConfigStore(mkdtempSync(join(tmpdir(), "tb-"))); bad.save({ serverUrl: `http://localhost:${port}`, token: "x".repeat(43), tallyPort });
    const b = new Bridge(bad, new Journal(mkdtempSync(join(tmpdir(), "tb-")))); b.start();
    await vi.waitFor(() => expect(b.link.detail).toMatch(/refused this token/), { timeout: 5000 });
    await b.stop();
  });
  it("creates a new voucher after one was deleted in Tally and the invoice reopened", async () => {
    const books = tally.company().vouchers;
    books.splice(books.findIndex((v) => v.ref === "ASC/PI/2026-27/101"), 1);
    const before = books.length;
    await lib.reopenInvoice(second, user);
    await post(second); await until(second, "posted");
    expect(books).toHaveLength(before + 1);
  });
  it("shows the connector which PIs are pending and which are resolved", async () => {
    const find = (id: string) => { const v = bridge.pis.view(); return [v.pending.find((p) => p.id === id)?.status, v.resolved.find((p) => p.id === id)?.voucherNumber]; };
    const seen = (id: string, want: unknown[]) => vi.waitFor(() => expect(find(id)).toEqual(want), { timeout: 8000, interval: 50 });
    const id = (await lib.uploadInvoice(pdf("igst", ["copy", "8"]), user)).id;
    await seen(id, ["ready", undefined]);
    await rename(id, "ASC/PI/2026-27/107");
    const party = tally.company().ledgers.pop()!;
    await post(id); await seen(id, ["failed", undefined]);
    expect(bridge.pis.view().pending.find((p) => p.id === id)).toMatchObject({ piNumber: "ASC/PI/2026-27/107", company: "Acme Steel Centre", problem: expect.stringContaining(party.name) });
    tally.company().ledgers.push(party);
    await post(id); await until(id, "posted");
    await seen(id, [undefined, (await lib.getInvoice(id)).tally!.voucherNumber]);
    await lib.reopenInvoice(id, user); await seen(id, ["ready", undefined].map((s) => s && expect.stringMatching(/needs_review|ready/)));
    await lib.deleteInvoice(id, user); await seen(id, [undefined, undefined]);
    // One nobody has given a company yet is pending too; other computers' PIs are not shown.
    await lib.reopenInvoice(second, user);
    await db.update(invoices).set({ companyId: null, status: "needs_review" }).where(eq(invoices.id, second));
    await seen(second, ["needs_review", undefined]);
    expect(bridge.pis.view().pending.find((p) => p.id === second)!.company).toBeNull();
    const [other] = await db.insert(connectors).values({ name: "Other", tokenHash: "x" }).returning();
    expect(await lib.trackedPis(other!.id)).toMatchObject({ pendingCount: 1, resolvedCount: 0 });
    const v = bridge.pis.view();
    expect([v.pendingCount, v.resolvedCount]).toEqual([v.pending.length, v.resolved.length]);
  });
  it("keeps the old lists when Tally answers with nothing", async () => {
    const groups = tally.company().groups; tally.company().groups = [];
    const count = (await db.select().from(masters)).length;
    await enqueueSync({ id: companyId, connectorId, tallyName: "Raymond Steel Centre", tallyGuid: null });
    await vi.waitFor(async () => expect((await db.select().from(jobs).where(eq(jobs.type, "sync_masters"))).some((j) => j.status === "failed")).toBe(true), { timeout: 8000 });
    expect((await db.select().from(masters)).length).toBe(count);
    tally.company().groups = groups;
  });

  const admin = () => ({ ...user, role: "admin" as const });
  const company = async (id: string) => (await co.listCompanies()).find((c) => c.id === id);
  it("deletes an invoice for good, but not on its way to Tally, nor from Tally's side", async () => {
    await bridge.stop();
    const id = (await lib.uploadInvoice(pdf("igst", ["copy", "9"]), user)).id;
    await rename(id, "ASC/PI/2026-27/109"); await post(id);
    await expect(lib.deleteInvoice(id, admin())).rejects.toMatchObject({ code: "LOCKED" });
    await expect(co.deleteCompany(companyId, true, admin())).rejects.toMatchObject({ code: "LOCKED" });
    await expect(co.deleteConnector(connectorId, admin())).rejects.toMatchObject({ code: "LOCKED" });
    bridge = start(); await until(id, "posted");
    const vouchers = tally.company().vouchers.length;
    await expect(lib.deleteInvoice(id, user)).rejects.toMatchObject({ status: 403 });
    await lib.deleteInvoice(id, admin());
    await expect(lib.getInvoice(id)).rejects.toMatchObject({ status: 404 });
    expect(await db.select().from(jobs).where(eq(jobs.invoiceId, id))).toHaveLength(0);
    expect(tally.company().vouchers).toHaveLength(vouchers);
    // Uploaded once more, Tally itself still knows the PI number.
    const again = (await lib.uploadInvoice(pdf("igst", ["copy", "9"]), user)).id;
    await rename(again, "ASC/PI/2026-27/109"); await post(again); await until(again, "failed");
    expect((await lib.getInvoice(again)).postError).toMatchObject({ code: "DUPLICATE" });
  });
  it("keeps companies and invoices when the connector is deleted, and links them to the next one", async () => {
    await co.deleteConnector(connectorId, admin());
    await bridge.stop();
    expect(await company(companyId)).toMatchObject({ connectorId: null, tallyName: "Raymond Steel Centre" });
    await db.update(companies).set({ tallyGuid: "raymond-company-guid" });
    connectorId = (await db.insert(connectors).values({ name: "New PC", tokenHash: sha256(token) }).returning())[0]!.id;
    bridge = start();
    await vi.waitFor(async () => expect((await company(companyId))!.connectorId).toBe(connectorId), { timeout: 8000 });
  });
  it("adds a company from Tally by choosing it, and finds its invoices", async () => {
    const mine = (await db.select().from(invoices).where(eq(invoices.companyId, companyId))).map((i) => i.id), posted = (await db.select().from(invoices).where(eq(invoices.status, "posted"))).length;
    expect(mine.length).toBeGreaterThan(3);
    await co.deleteCompany(companyId, false, admin());
    expect((await db.select().from(invoices).where(eq(invoices.status, "posted"))).length).toBe(posted);
    expect((await db.select().from(masters)).length).toBe(0);
    await vi.waitFor(async () => expect((await db.select().from(connectors).where(eq(connectors.id, connectorId)))[0]!.status?.companies[0]?.gstin).toBeTruthy(), { timeout: 8000 });
    // The fixtures are from Acme, so make this Tally company Acme.
    const known = (await db.select().from(connectors).where(eq(connectors.id, connectorId)))[0]!.status!;
    await db.update(connectors).set({ status: { ...known, companies: known.companies.map((c) => (c.name === "Raymond Steel Centre" ? { ...c, gstin: "24AAPFU0939F1Z1" } : c)) } }).where(eq(connectors.id, connectorId));
    companyId = await co.addFromTally(connectorId, "Raymond Steel Centre", admin());
    expect(await company(companyId)).toMatchObject({ name: "Raymond Steel Centre", gstin: "24AAPFU0939F1Z1", stateCode: "24", invoiceCount: expect.any(Number) });
    expect(new Set((await db.select().from(invoices).where(eq(invoices.companyId, companyId))).map((i) => i.id))).toEqual(new Set([...mine, second]));
    await vi.waitFor(async () => expect((await company(companyId))!.settings.voucherTypeGuid).toBeTruthy(), { timeout: 8000 });
    expect((await company(companyId))!.settings).toMatchObject({ voucherTypeGuid: await guid("Sales"), salesInterGuid: await guid("Sales GST Interstate"), salesIntraGuid: await guid("Sales GST Local"), roundOffGuid: await guid("Round Off"), optionalVoucher: true });
    expect(await co.addFromTally(connectorId, "Raymond Steel Centre", admin())).toBe(companyId);
    await expect(co.addFromTally(connectorId, "Nobody", admin())).rejects.toMatchObject({ status: 404 });
  });
  it("takes the GSTIN from an uploaded invoice when Tally doesn't give it, and asks for the state when nobody knows", async () => {
    const known = (await db.select().from(connectors).where(eq(connectors.id, connectorId)))[0]!.status!;
    await db.update(connectors).set({ status: { ...known, companies: [{ name: "Acme Steel Centre (from 1-Apr-2026)", guid: "acme" }, { name: "Nowhere Traders", guid: "nw" }] } }).where(eq(connectors.id, connectorId));
    await co.deleteCompany(companyId, false, admin());
    const id = await co.addFromTally(connectorId, "Acme Steel Centre (from 1-Apr-2026)", admin());
    expect(await company(id)).toMatchObject({ name: "Acme Steel Centre", gstin: "24AAPFU0939F1Z1", stateCode: "24" });
    await expect(co.addFromTally(connectorId, "Nowhere Traders", admin())).rejects.toMatchObject({ code: "NEEDS_STATE", extra: { name: "Nowhere Traders" } });
    await co.deleteCompany(id, true, admin());
    expect(await db.select().from(invoices)).toHaveLength(0);
  });
});
