import { companies, connectors, db, invoices, jobs, masters, memories, type Tx } from "@/db";
import { createMasterResultSchema, syncResultSchema, voucherResultSchema, type Job, type JobError, type VoucherPayload } from "@tally-bridge/shared";
import { and, asc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { audit } from "./errors";
import { firstSettings, lessons } from "./resolve";

export const ONLINE_WINDOW = 50_000;
export const isOnline = (c: { lastSeenAt: Date | null; revokedAt: Date | null }) => !c.revokedAt && !!c.lastSeenAt && Date.now() - c.lastSeenAt.getTime() < ONLINE_WINDOW;

const LIFETIME = { post_voucher: 24 * 3600_000, create_master: 10 * 60_000, sync_masters: 3600_000 };
type Target = { connectorId: string; companyId: string; invoiceId?: string; userId?: string | null };

/** Jobs live in the database, so they survive restarts of either side. */
export async function enqueue(tx: Tx | typeof db, job: Job, t: Target): Promise<string> {
  const [row] = await tx.insert(jobs).values({ type: job.type, payload: job.payload, connectorId: t.connectorId, companyId: t.companyId, invoiceId: t.invoiceId ?? null, createdBy: t.userId ?? null, expiresAt: new Date(Date.now() + LIFETIME[job.type]) }).returning({ id: jobs.id });
  return row!.id;
}
/** Starts a sync unless one is already waiting. */
export async function enqueueSync(company: { id: string; connectorId: string; tallyName: string; tallyGuid: string | null }, userId?: string) {
  await db.insert(jobs).values({ type: "sync_masters", payload: { company: { name: company.tallyName, ...(company.tallyGuid ? { guid: company.tallyGuid } : {}) } }, connectorId: company.connectorId, companyId: company.id, createdBy: userId ?? null, expiresAt: new Date(Date.now() + LIFETIME.sync_masters) }).onConflictDoNothing();
}

/** Takes the next job for a connector. SKIP LOCKED keeps two servers from taking the same one. */
export async function claimNext(connectorId: string) {
  return db.transaction(async (tx) => {
    const [next] = await tx.select().from(jobs).where(and(eq(jobs.connectorId, connectorId), eq(jobs.status, "queued"), sql`${jobs.expiresAt} > now()`))
      // Someone is waiting for a posting; a sync can take its turn after.
      .orderBy(sql`case ${jobs.type} when 'sync_masters' then 1 else 0 end`, asc(jobs.createdAt)).limit(1).for("update", { skipLocked: true });
    if (!next) return null;
    await tx.update(jobs).set({ status: "sent", sentAt: new Date(), attempts: next.attempts + 1 }).where(eq(jobs.id, next.id));
    return next;
  });
}
/** The connector reconnected: whatever it was doing is offered again. It recognises work it already finished. */
export const requeueSent = (connectorId: string) => db.update(jobs).set({ status: "queued" }).where(and(eq(jobs.connectorId, connectorId), eq(jobs.status, "sent")));

export async function finishJob(connectorId: string, jobId: string, raw: unknown): Promise<string | null> {
  const [job] = await db.select().from(jobs).where(and(eq(jobs.id, jobId), eq(jobs.connectorId, connectorId)));
  if (!job || job.status === "succeeded") return null;
  if (job.type === "post_voucher") {
    const result = voucherResultSchema.parse(raw), payload = job.payload as VoucherPayload;
    await db.transaction(async (tx) => {
      await tx.update(jobs).set({ status: "succeeded", result, error: null, finishedAt: new Date() }).where(eq(jobs.id, jobId));
      // Accepted even after a timeout was shown: the voucher exists. The key check skips invoices reopened since.
      const [i] = await tx.select().from(invoices).where(eq(invoices.id, job.invoiceId!)).for("update");
      if (!i || `tb-${i.id}-${i.postRevision}` !== payload.key || i.status === "posted") return;
      await tx.update(invoices).set({ status: "posted", tally: result, postError: null, postedAt: new Date(), version: i.version + 1, updatedAt: new Date() }).where(eq(invoices.id, i.id));
      const [company] = await tx.select().from(companies).where(eq(companies.id, job.companyId));
      const all = new Map((await tx.select({ d: masters.data }).from(masters).where(eq(masters.companyId, job.companyId))).map((m) => [m.d.guid, m.d]));
      const learned = lessons(i.data, i.mapping, company!.stateCode, all).map((l) => ({ ...l, companyId: job.companyId, updatedAt: new Date() }));
      if (learned.length) await tx.insert(memories).values(learned).onConflictDoUpdate({ target: [memories.companyId, memories.kind, memories.key], set: { guid: sql`excluded.guid`, updatedAt: sql`excluded.updated_at` } });
      await audit(tx, null, "invoice.posted", i.id, { voucherNumber: result.voucherNumber, masterId: result.masterId, recovered: result.recovered, verified: result.verified });
    });
    return job.companyId;
  }
  if (job.type === "sync_masters") {
    const { masters: list } = syncResultSchema.parse(raw);
    await db.transaction(async (tx) => {
      // Tally cut short or empty would wipe everything people rely on; a real company always has groups.
      if (!list.some((m) => m.kind === "group")) throw new Error("Tally returned no groups; keeping the previous masters");
      await tx.delete(masters).where(eq(masters.companyId, job.companyId));
      for (let n = 0; n < list.length; n += 1000) await tx.insert(masters).values(list.slice(n, n + 1000).map((m) => ({ companyId: job.companyId, kind: m.kind, guid: m.guid, data: m })));
      const [c] = await tx.select().from(companies).where(eq(companies.id, job.companyId)).for("update");
      // Only until it is set up: later, an empty setting is somebody's choice.
      const fresh = !!c && (!c.mastersSyncedAt || !c.settings.voucherTypeGuid);
      await tx.update(companies).set({ mastersSyncedAt: new Date(), ...(fresh ? { settings: firstSettings(c.settings, list) } : {}) }).where(eq(companies.id, job.companyId));
      await tx.update(jobs).set({ status: "succeeded", result: { count: list.length }, error: null, finishedAt: new Date() }).where(eq(jobs.id, jobId));
    });
    return job.companyId;
  }
  const { master } = createMasterResultSchema.parse(raw);
  await db.transaction(async (tx) => {
    await tx.insert(masters).values({ companyId: job.companyId, kind: master.kind, guid: master.guid, data: master }).onConflictDoUpdate({ target: [masters.companyId, masters.kind, masters.guid], set: { data: master } });
    await tx.update(jobs).set({ status: "succeeded", result: { master }, error: null, finishedAt: new Date() }).where(eq(jobs.id, jobId));
    await audit(tx, null, "master.created", master.guid, { name: master.name, kind: master.kind });
  });
  return job.companyId;
}

export async function failJob(jobId: string, error: JobError, connectorId?: string) {
  await db.transaction(async (tx) => {
    const [job] = await tx.update(jobs).set({ status: "failed", error, finishedAt: new Date() }).where(and(eq(jobs.id, jobId), inArray(jobs.status, ["queued", "sent"]), connectorId ? eq(jobs.connectorId, connectorId) : undefined)).returning();
    if (job?.type !== "post_voucher") return;
    await tx.update(invoices).set({ status: "failed", postError: error, version: sql`${invoices.version} + 1`, updatedAt: new Date() }).where(and(eq(invoices.id, job.invoiceId!), eq(invoices.status, "posting")));
    await audit(tx, null, "invoice.post_failed", job.invoiceId!, { code: error.code, message: error.message });
  });
}

/** Nothing may wait for ever: gives up on jobs nobody will answer, with an honest message. */
export async function sweep() {
  const stale = await db.select({ id: jobs.id, status: jobs.status }).from(jobs).where(or(and(eq(jobs.status, "queued"), lt(jobs.expiresAt, new Date())), and(eq(jobs.status, "sent"), lt(jobs.sentAt, new Date(Date.now() - 15 * 60_000)))));
  for (const j of stale) await failJob(j.id, j.status === "queued"
    ? { code: "EXPIRED", message: "The Tally computer didn't come online in time. Nothing was sent. Try again when it's on.", retryable: true }
    : { code: "UNCERTAIN", message: "The Tally computer took the job but never answered. Post again when it's online: it checks Tally first and won't create a second voucher.", retryable: true });
  // Refresh lists twice a day for connectors that are here.
  const due = await db.select({ id: companies.id, connectorId: companies.connectorId, tallyName: companies.tallyName, tallyGuid: companies.tallyGuid, status: connectors.status }).from(companies).innerJoin(connectors, eq(connectors.id, companies.connectorId))
    .where(and(isNull(connectors.revokedAt), sql`${connectors.lastSeenAt} > now() - interval '50 seconds'`, or(isNull(companies.mastersSyncedAt), lt(companies.mastersSyncedAt, new Date(Date.now() - 12 * 3600_000)))));
  for (const c of due) {
    if (!c.tallyName || !c.status?.companies.some((x) => x.name === c.tallyName)) continue;
    const [recent] = await db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.companyId, c.id), eq(jobs.type, "sync_masters"), sql`${jobs.createdAt} > now() - interval '15 minutes'`)).limit(1);
    if (!recent) await enqueueSync({ id: c.id, connectorId: c.connectorId!, tallyName: c.tallyName, tallyGuid: c.tallyGuid });
  }
}
