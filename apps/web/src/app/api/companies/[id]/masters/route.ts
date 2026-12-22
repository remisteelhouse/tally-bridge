import { companies, connectors, db, jobs, masters } from "@/db";
import { HttpError, route } from "@/lib/http";
import { enqueue, isOnline } from "@/lib/jobs";
import { createMasterSchema, isPartyLedger, isSalesLedger, isTaxLedger, MASTER_KINDS, voucherKindOf, type Master } from "@tally-bridge/shared";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
const FILTERS: Record<string, (m: Master) => boolean> = { party: isPartyLedger, tax: isTaxLedger, sales: isSalesLedger, other: (m) => !isPartyLedger(m), sales_voucher: (m) => voucherKindOf(m) !== null };
const query = z.object({ kind: z.enum(MASTER_KINDS), filter: z.string().optional(), q: z.string().max(100).default("") });
export const GET = route("viewer", async ({ req, params }) => {
  const f = query.parse(Object.fromEntries(req.nextUrl.searchParams));
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = await db.select({ d: masters.data }).from(masters).where(and(eq(masters.companyId, params.id!), eq(masters.kind, f.kind))).orderBy(masters.guid);
  const hits = rows.map((r) => r.d).filter((m) => (FILTERS[f.filter ?? ""]?.(m) ?? true) && words.every((w) => `${m.name} ${m.gstin ?? ""}`.toLowerCase().includes(w)));
  hits.sort((a, b) => a.name.localeCompare(b.name));
  return { rows: hits.slice(0, 60).map((m) => ({ guid: m.guid, name: m.name, detail: m.unit ?? m.gstin ?? m.parent, unit: m.unit ?? null })), total: hits.length };
});
/** Creates a ledger or stock item in Tally. The answer comes through /api/jobs/:id. */
export const POST = route("operator", async ({ req, params, user }) => {
  const master = createMasterSchema.parse(await req.json());
  const [c] = await db.select().from(companies).where(eq(companies.id, params.id!));
  if (!c?.connectorId || !c.tallyName) throw new HttpError(422, "Link this company to Tally first.");
  const [k] = await db.select().from(connectors).where(eq(connectors.id, c.connectorId));
  if (!k || !isOnline(k)) throw new HttpError(409, "The Tally computer is offline. Try again when it's on.");
  const [waiting] = await db.select({ payload: jobs.payload }).from(jobs).where(and(eq(jobs.companyId, c.id), eq(jobs.type, "create_master"), eq(jobs.status, "queued"))).orderBy(desc(jobs.createdAt)).limit(1);
  if (waiting && (waiting.payload as { master: { name: string } }).master.name === master.name) throw new HttpError(409, "This is already being created.");
  return { jobId: await enqueue(db, { type: "create_master", payload: { company: { name: c.tallyName, ...(c.tallyGuid ? { guid: c.tallyGuid } : {}) }, master } }, { connectorId: c.connectorId, companyId: c.id, userId: user.id }) };
});
