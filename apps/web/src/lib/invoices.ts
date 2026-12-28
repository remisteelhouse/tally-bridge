import { companies, connectors, db, invoiceFiles, invoices, jobs, masters, memories, type Tx } from "@/db";
import { emptyMapping, firmName, normalizeParty, PI_LIMIT, type PiList, type TrackedPi, type InvoiceData, type Mapping, type Master } from "@tally-bridge/shared";
import { and, count, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { SessionUser } from "./auth";
import { sha256 } from "./auth";
import { readInvoice, type Reading } from "./extract";
import { ReadError } from "./extract/gemini";
import { audit, HttpError, pgError } from "./errors";
import { enqueue, isOnline } from "./jobs";
import { memoKey, resolveInvoice, type CompanyInfo, type Memory, type Resolved } from "./resolve";

type Row = typeof invoices.$inferSelect;
const MAX_FILE = 10 * 1024 * 1024;
export const postKey = (i: Pick<Row, "id" | "postRevision">) => `tb-${i.id}-${i.postRevision}`;
const indexed = (d: InvoiceData) => ({ piNumber: d.piNumber, buyerName: d.buyer.name, invoiceDate: d.date, grandTotal: d.grandTotal });

export async function companyContext(companyId: string | null, tx: Tx | typeof db = db): Promise<{ company: CompanyInfo | null; list: Master[]; memory: Memory }> {
  if (!companyId) return { company: null, list: [], memory: new Map() };
  const [company] = await tx.select().from(companies).where(eq(companies.id, companyId));
  if (!company) return { company: null, list: [], memory: new Map() };
  const list = (await tx.select({ data: masters.data }).from(masters).where(eq(masters.companyId, companyId))).map((m) => m.data);
  const memory = new Map((await tx.select().from(memories).where(eq(memories.companyId, companyId))).map((m) => [memoKey(m.kind, m.key), m.guid]));
  return { company, list, memory };
}
const resolveRow = (i: Row, c: Awaited<ReturnType<typeof companyContext>>, allowDuplicate = false): Resolved =>
  resolveInvoice(i.data, i.mapping, c.company, c.list, c.memory, { key: postKey(i), allowDuplicate });
const openStatus = (i: Pick<Row, "source" | "reviewed">, r: Resolved) => (r.ready && (i.source === "template" || i.reviewed) ? "ready" as const : "needs_review" as const);

/** Masters or memory changed: invoices still waiting may now be ready, or no longer. */
export async function refreshOpenInvoices(companyId: string) {
  const open = await db.select().from(invoices).where(and(eq(invoices.companyId, companyId), inArray(invoices.status, ["needs_review", "ready"]))).orderBy(desc(invoices.createdAt)).limit(500);
  if (!open.length) return;
  const ctx = await companyContext(companyId);
  for (const i of open) {
    const status = openStatus(i, resolveRow(i, ctx));
    if (status !== i.status) await db.update(invoices).set({ status }).where(and(eq(invoices.id, i.id), eq(invoices.version, i.version), inArray(invoices.status, ["needs_review", "ready"])));
  }
}

const firmKey = (s: string) => normalizeParty(firmName(s));
async function companyFor(d: InvoiceData): Promise<string | null> {
  const all = await db.select({ id: companies.id, name: companies.name, gstin: companies.gstin }).from(companies);
  const name = firmKey(d.seller.name);
  const byGstin = d.seller.gstin ? all.filter((c) => c.gstin === d.seller.gstin) : [];
  if (byGstin.length === 1) return byGstin[0]!.id;
  // Two firms of one owner can share a GSTIN; the letterhead then decides.
  const byName = (byGstin.length ? byGstin : all).filter((c) => !!name && firmKey(c.name) === name);
  if (byName.length === 1) return byName[0]!.id;
  // Chosen by hand before for this very letterhead and GSTIN: the same again.
  if (!d.seller.gstin || !name) return null;
  const before = await db.selectDistinct({ id: invoices.companyId, seller: sql<string>`${invoices.data}->'seller'->>'name'` }).from(invoices).where(and(sql`${invoices.data}->'seller'->>'gstin' = ${d.seller.gstin}`, sql`${invoices.companyId} is not null`, ne(invoices.status, "discarded")));
  const ids = new Set(before.filter((b) => firmKey(b.seller) === name).map((b) => b.id));
  return ids.size === 1 ? [...ids][0]! : null;
}
/** Invoices without a company that clearly belong to one: it was added, or filled in, after they were uploaded. */
export async function adoptInvoices() {
  const homeless = await db.select({ id: invoices.id, version: invoices.version, status: invoices.status, data: invoices.data }).from(invoices).where(and(isNull(invoices.companyId), ne(invoices.status, "discarded"))).orderBy(desc(invoices.createdAt)).limit(500);
  const touched = new Set<string>();
  for (const i of homeless) {
    const companyId = await companyFor(i.data);
    if (!companyId) continue;
    await db.update(invoices).set({ companyId, version: i.version + 1, updatedAt: new Date(), ...(i.status === "posted" ? {} : { mapping: emptyMapping() }) }).where(and(eq(invoices.id, i.id), eq(invoices.version, i.version), isNull(invoices.companyId)));
    touched.add(companyId);
  }
  for (const id of touched) await refreshOpenInvoices(id);
}
/** What an uploaded invoice says about the firm that issued it. */
export async function sellerOnInvoice(firm: string): Promise<InvoiceData["seller"] | null> {
  const rows = await db.select({ data: invoices.data }).from(invoices).where(and(isNull(invoices.companyId), ne(invoices.status, "discarded"))).orderBy(desc(invoices.createdAt)).limit(200);
  const same = rows.map((r) => r.data.seller).filter((s) => firmKey(s.name) === firmKey(firm));
  return same.find((s) => s.gstin) ?? same[0] ?? null;
}

export async function uploadInvoice(file: File, user: SessionUser): Promise<{ id: string; existing: boolean }> {
  if (file.size > MAX_FILE) throw new HttpError(413, "The file is larger than 10 MB.");
  const bytes = Buffer.from(await file.arrayBuffer());
  if (!bytes.subarray(0, 1024).includes("%PDF-")) throw new HttpError(415, "This isn't a PDF file.");
  const hash = sha256(bytes);
  const same = () => db.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.fileSha256, hash), ne(invoices.status, "discarded")));
  const [seen] = await same();
  if (seen) return { id: seen.id, existing: true };

  let reading: Reading;
  try { reading = await readInvoice(bytes); } catch (e) { if (e instanceof ReadError) throw new HttpError(422, e.message); throw e; }
  const companyId = await companyFor(reading.data);
  const row = { companyId, source: reading.source, readNote: reading.note, data: reading.data, original: reading.data, mapping: emptyMapping(), ...indexed(reading.data) };
  const ctx = await companyContext(companyId);
  try {
    return await db.transaction(async (tx) => {
      const [i] = await tx.insert(invoices).values({ ...row, status: "needs_review", fileName: file.name.slice(0, 255) || "invoice.pdf", fileSha256: hash, createdBy: user.id }).returning();
      await tx.insert(invoiceFiles).values({ invoiceId: i!.id, bytes });
      await tx.update(invoices).set({ status: openStatus(i!, resolveRow(i!, ctx)) }).where(eq(invoices.id, i!.id));
      await audit(tx, user, "invoice.uploaded", i!.id, { fileName: file.name, piNumber: reading.data.piNumber, readBy: reading.source });
      return { id: i!.id, existing: false };
    });
  } catch (e) {
    const [other] = pgError(e) === "23505" ? await same() : [];
    if (other) return { id: other.id, existing: true };
    throw e;
  }
}

const PENDING = ["needs_review", "ready", "posting", "failed"] as const;
/** What the connector's window shows: PIs of its companies, and those nobody has given a company yet. */
export async function trackedPis(connectorId: string): Promise<PiList> {
  const mine = or(eq(companies.connectorId, connectorId), isNull(invoices.companyId));
  const pending = and(mine, inArray(invoices.status, [...PENDING])), resolved = and(eq(companies.connectorId, connectorId), eq(invoices.status, "posted"));
  const rows = (where: typeof mine, order: typeof invoices.createdAt | typeof invoices.postedAt) => db.select({ i: {
    id: invoices.id, postRevision: invoices.postRevision, piNumber: invoices.piNumber, fileName: invoices.fileName, buyerName: invoices.buyerName, invoiceDate: invoices.invoiceDate,
    grandTotal: invoices.grandTotal, status: invoices.status, postError: invoices.postError, tally: invoices.tally, postedAt: invoices.postedAt }, company: companies.name })
    .from(invoices).leftJoin(companies, eq(companies.id, invoices.companyId)).where(where).orderBy(desc(order), desc(invoices.id)).limit(PI_LIMIT);
  const total = async (where: typeof mine) => (await db.select({ n: count() }).from(invoices).leftJoin(companies, eq(companies.id, invoices.companyId)).where(where))[0]!.n;
  const show = ({ i, company }: Awaited<ReturnType<typeof rows>>[number]): TrackedPi => ({
    id: i.id, key: postKey(i), piNumber: i.piNumber, fileName: i.fileName, buyer: i.buyerName, company, date: i.invoiceDate, total: i.grandTotal, status: i.status as TrackedPi["status"],
    problem: i.status === "failed" ? i.postError?.message ?? null : null, voucherNumber: i.tally?.voucherNumber || null, optional: i.tally?.optional ?? false, postedAt: i.postedAt?.toISOString() ?? null });
  const [p, r, pendingCount, resolvedCount] = await Promise.all([rows(pending, invoices.createdAt), rows(resolved, invoices.postedAt), total(pending), total(resolved)]);
  return { pending: p.map(show), resolved: r.map(show), pendingCount, resolvedCount };
}

export async function getInvoice(id: string): Promise<Row> {
  const [i] = await db.select().from(invoices).where(eq(invoices.id, id));
  if (!i) throw new HttpError(404, "This invoice doesn't exist.");
  return i;
}
const twins = (i: Pick<Row, "id" | "companyId" | "piNumber">, statuses?: Row["status"][]) => (i.companyId && i.piNumber
  ? db.select({ id: invoices.id, status: invoices.status, tally: invoices.tally }).from(invoices).where(and(eq(invoices.companyId, i.companyId), sql`lower(${invoices.piNumber}) = lower(${i.piNumber})`, ne(invoices.id, i.id), statuses ? inArray(invoices.status, statuses) : ne(invoices.status, "discarded")))
  : Promise.resolve([]));

export async function invoiceDetail(id: string) {
  const i = await getInvoice(id);
  const ctx = await companyContext(i.companyId);
  const r = resolveRow(i, ctx);
  const [job] = i.status === "posting" ? await db.select({ id: jobs.id, status: jobs.status, connectorId: jobs.connectorId }).from(jobs).where(and(eq(jobs.invoiceId, id), eq(jobs.type, "post_voucher"))).orderBy(desc(jobs.createdAt)).limit(1) : [];
  const [connector] = job ? await db.select().from(connectors).where(eq(connectors.id, job.connectorId)) : [];
  const used = new Set([r.mapping.party, r.mapping.sales, r.mapping.roundOff, ...Object.values(r.mapping.lines), ...Object.values(r.mapping.charges), ...Object.values(r.mapping.taxes)]);
  const { original: _o, ...rest } = i;
  return {
    ...rest, own: i.mapping, mapping: r.mapping, origins: r.origins, suggestions: r.suggestions, issues: r.issues, ready: r.ready, twins: await twins(i),
    names: Object.fromEntries(ctx.list.filter((m) => used.has(m.guid)).map((m) => [m.guid, { name: m.name, unit: m.unit ?? null }])),
    company: ctx.company ? { id: ctx.company.id, name: ctx.company.name, stateCode: ctx.company.stateCode } : null,
    job: job ? { id: job.id, status: job.status, connectorOnline: connector ? isOnline(connector) : false } : null,
  };
}
export type InvoiceDetail = Awaited<ReturnType<typeof invoiceDetail>>;

const EDITABLE: Row["status"][] = ["needs_review", "ready", "failed"];
const conflict = () => new HttpError(409, "Someone else changed this invoice. Reload to see their version.", "STALE");

export async function saveInvoice(id: string, version: number, patch: { data?: InvoiceData | undefined; mapping?: Mapping | undefined; companyId?: string | undefined }, user: SessionUser) {
  const i = await getInvoice(id);
  if (!EDITABLE.includes(i.status)) throw new HttpError(409, "This invoice can't be edited now.", "LOCKED");
  if (i.version !== version) throw conflict();
  // GUIDs belong to one company's books, so changing company starts the mapping again.
  const moved = patch.companyId !== undefined && patch.companyId !== i.companyId;
  const next = { ...i, data: patch.data ?? i.data, mapping: moved ? emptyMapping() : patch.mapping ?? i.mapping, companyId: patch.companyId ?? i.companyId, reviewed: true };
  const status = openStatus(next, resolveRow(next, await companyContext(next.companyId)));
  await db.transaction(async (tx) => {
    const done = await tx.update(invoices).set({ data: next.data, mapping: next.mapping, companyId: next.companyId, reviewed: true, status, postError: null, version: version + 1, updatedAt: new Date(), ...indexed(next.data) })
      .where(and(eq(invoices.id, id), eq(invoices.version, version), inArray(invoices.status, EDITABLE))).returning({ id: invoices.id });
    if (!done.length) throw conflict();
    await audit(tx, user, "invoice.saved", id, patch.data ? { changed: Object.keys(patch.data).filter((k) => JSON.stringify(patch.data![k as keyof InvoiceData]) !== JSON.stringify(i.data[k as keyof InvoiceData])) } : {});
  });
}

export async function postInvoice(id: string, input: { version: number; confirm: boolean; allowDuplicate: boolean }, user: SessionUser) {
  const i = await getInvoice(id);
  if (!EDITABLE.includes(i.status)) throw new HttpError(409, i.status === "posted" ? "This invoice is already in Tally." : "This invoice is already on its way to Tally.", "LOCKED");
  if (i.version !== input.version) throw conflict();
  const r = resolveRow(i, await companyContext(i.companyId), input.allowDuplicate);
  if (!r.payload) throw new HttpError(422, r.issues.find((x) => x.severity === "error")?.message ?? "This invoice isn't complete.", "INCOMPLETE");
  if (!input.confirm && !(r.ready && (i.source === "template" || i.reviewed))) throw new HttpError(422, "Open this invoice and check the suggested items first.", "UNCONFIRMED");
  if (!input.allowDuplicate) {
    const [twin] = await twins(i, ["posting", "posted"]);
    if (twin) throw new HttpError(409, `PI ${i.piNumber} was already posted from another upload${twin.tally?.voucherNumber ? ` as voucher ${twin.tally.voucherNumber}` : ""}.`, "DUPLICATE", { otherId: twin.id });
  }
  const [c] = await db.select({ connectorId: companies.connectorId }).from(companies).where(eq(companies.id, i.companyId!));
  if (!c?.connectorId) throw new HttpError(422, "This company has no connector. Set one in Companies.", "NO_CONNECTOR");
  try {
    await db.transaction(async (tx) => {
      const done = await tx.update(invoices).set({ status: "posting", mapping: r.mapping, reviewed: true, postError: null, version: i.version + 1, updatedAt: new Date() })
        .where(and(eq(invoices.id, id), eq(invoices.version, i.version), inArray(invoices.status, EDITABLE))).returning({ id: invoices.id });
      if (!done.length) throw conflict();
      await enqueue(tx, { type: "post_voucher", payload: r.payload! }, { connectorId: c.connectorId!, companyId: i.companyId!, invoiceId: id, userId: user.id });
      await audit(tx, user, "invoice.post_requested", id, { piNumber: i.piNumber, total: i.grandTotal, allowDuplicate: input.allowDuplicate });
    });
  } catch (e) { if (pgError(e) === "23505") throw new HttpError(409, "This invoice is already on its way to Tally.", "LOCKED"); throw e; }
}

/** Only while the connector hasn't picked it up: after that Tally may already have it. */
export async function cancelPosting(id: string, user: SessionUser) {
  await db.transaction(async (tx) => {
    const done = await tx.update(jobs).set({ status: "cancelled", finishedAt: new Date() }).where(and(eq(jobs.invoiceId, id), eq(jobs.type, "post_voucher"), eq(jobs.status, "queued"), eq(jobs.attempts, 0))).returning({ id: jobs.id });
    if (!done.length) throw new HttpError(409, "It has already been sent to the Tally computer and can't be cancelled.", "LOCKED");
    await tx.update(invoices).set({ status: "ready", version: sql`${invoices.version} + 1`, updatedAt: new Date() }).where(and(eq(invoices.id, id), eq(invoices.status, "posting")));
    await audit(tx, user, "invoice.post_cancelled", id);
  });
}
/** For a voucher deleted in Tally: a new revision gets a new key, so it can be created again. */
export async function reopenInvoice(id: string, user: SessionUser) {
  await db.transaction(async (tx) => {
    const done = await tx.update(invoices).set({ status: "needs_review", tally: null, postedAt: null, postRevision: sql`${invoices.postRevision} + 1`, version: sql`${invoices.version} + 1`, updatedAt: new Date() })
      .where(and(eq(invoices.id, id), eq(invoices.status, "posted"))).returning({ id: invoices.id });
    if (!done.length) throw new HttpError(409, "Only a posted invoice can be reopened.", "LOCKED");
    await audit(tx, user, "invoice.reopened", id);
  });
}
/** For good, with its PDF. The voucher in Tally, if there is one, stays: a second posting would still be caught there by its PI number. */
export async function deleteInvoice(id: string, user: SessionUser) {
  await db.transaction(async (tx) => {
    const [i] = await tx.select().from(invoices).where(eq(invoices.id, id)).for("update");
    if (!i) throw new HttpError(404, "This invoice doesn't exist.");
    if (i.status === "posting") throw new HttpError(409, "This invoice is on its way to Tally. Cancel the posting or wait for the result, then delete it.", "LOCKED");
    if (i.status === "posted" && user.role !== "admin") throw new HttpError(403, "Only an administrator can delete an invoice that is in Tally.");
    await tx.delete(jobs).where(eq(jobs.invoiceId, id));
    await tx.delete(invoices).where(eq(invoices.id, id));
    await audit(tx, user, "invoice.deleted", id, { piNumber: i.piNumber || i.fileName, status: i.status, total: i.grandTotal, voucherNumber: i.tally?.voucherNumber });
  });
}
export async function rereadInvoice(id: string, version: number, user: SessionUser) {
  const i = await getInvoice(id);
  if (!EDITABLE.includes(i.status)) throw new HttpError(409, "This invoice can't be edited now.", "LOCKED");
  if (i.version !== version) throw conflict();
  const [f] = await db.select().from(invoiceFiles).where(eq(invoiceFiles.invoiceId, id));
  const reading = await readInvoice(f!.bytes, true);
  if (reading.source !== "ai") throw new HttpError(502, reading.note ?? "AI reading failed.");
  const done = await db.update(invoices).set({ data: reading.data, source: "ai", readNote: null, reviewed: false, status: "needs_review", mapping: emptyMapping(), companyId: i.companyId ?? await companyFor(reading.data), version: version + 1, updatedAt: new Date(), ...indexed(reading.data) })
    .where(and(eq(invoices.id, id), eq(invoices.version, version), inArray(invoices.status, EDITABLE))).returning({ id: invoices.id });
  if (!done.length) throw conflict();
  await audit(db, user, "invoice.read_again", id);
}
