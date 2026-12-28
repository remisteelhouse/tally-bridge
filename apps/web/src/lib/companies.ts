import { companies, connectors, db, invoices, jobs } from "@/db";
import { companySettingsSchema, emptyMapping, findStateCode, firmName, isValidGstin, STATES, type ConnectorStatus } from "@tally-bridge/shared";
import { and, count, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { SessionUser } from "./auth";
import { audit, HttpError, pgError } from "./errors";
import { adoptInvoices, sellerOnInvoice } from "./invoices";
import { enqueueSync, isOnline } from "./jobs";

const gstin = z.string().trim().toUpperCase().refine((g) => !g || isValidGstin(g), "This GSTIN fails its check digit");
export const companyInput = z.object({
  name: z.string().trim().min(1).max(200), gstin, stateCode: z.string().refine((s) => !!STATES[s], "Choose a state"),
  connectorId: z.uuid().nullable(), tallyName: z.string().trim().max(300).nullable(), settings: companySettingsSchema,
});
export async function listCompanies() {
  const rows = await db.select({ company: companies, connector: connectors }).from(companies).leftJoin(connectors, eq(connectors.id, companies.connectorId)).orderBy(companies.name);
  const counts = new Map((await db.select({ id: invoices.companyId, n: count() }).from(invoices).where(ne(invoices.status, "discarded")).groupBy(invoices.companyId)).map((c) => [c.id, c.n]));
  return rows.map(({ company, connector }) => ({ ...company, invoiceCount: counts.get(company.id) ?? 0, connectorOnline: connector ? isOnline(connector) : false,
    openInTally: !!connector && isOnline(connector) && !!connector.status?.companies.some((c) => c.name === company.tallyName) }));
}
export type CompanyRow = Omit<Awaited<ReturnType<typeof listCompanies>>[number], "mastersSyncedAt" | "createdAt"> & { mastersSyncedAt: string | null };
/** The GUID pins the link to that very company, not to whatever carries its name later. */
export async function tallyGuidFor(connectorId: string | null, name: string | null): Promise<string | null> {
  if (!connectorId || !name) return null;
  const [c] = await db.select({ status: connectors.status }).from(connectors).where(eq(connectors.id, connectorId));
  return c?.status?.companies.find((x) => x.name === name)?.guid || null;
}
export const nameTaken = (e: unknown): never => { if (pgError(e) === "23505") throw new HttpError(409, "There is already a company with this name."); throw e; };

/** Adds a company that is open in Tally, or links it again. Everything Tally or an uploaded invoice knows is filled in. */
export async function addFromTally(connectorId: string, tallyName: string, user: SessionUser): Promise<string> {
  const [k] = await db.select().from(connectors).where(and(eq(connectors.id, connectorId), isNull(connectors.revokedAt)));
  const t = k?.status?.companies.find((c) => c.name === tallyName);
  if (!k || !t) throw new HttpError(404, "This company isn't in the list from Tally any more. Open it in Tally and try again.");
  const link = { connectorId, tallyName, tallyGuid: t.guid || null };
  const [known] = await db.select().from(companies).where(or(t.guid ? eq(companies.tallyGuid, t.guid) : undefined, and(eq(companies.connectorId, connectorId), eq(companies.tallyName, tallyName))));
  let id = known?.id;
  if (known?.tallyGuid && t.guid && known.tallyGuid !== t.guid) throw new HttpError(409, `${known.name} is linked to other books with this name. Link it again in its settings.`);
  if (known) await db.update(companies).set(link).where(eq(companies.id, known.id));
  else {
    const seller = await sellerOnInvoice(tallyName);
    const gstin = t.gstin && isValidGstin(t.gstin) ? t.gstin : seller && isValidGstin(seller.gstin) ? seller.gstin : "";
    const stateCode = gstin.slice(0, 2) || findStateCode(t.state);
    if (!stateCode) throw new HttpError(422, "Tally didn't say which state this company is in. Choose it here.", "NEEDS_STATE", { name: firmName(tallyName) });
    const add = (name: string) => db.insert(companies).values({ name, gstin, stateCode, ...link, settings: companySettingsSchema.parse({}) }).returning({ id: companies.id });
    // Two years of one firm are two companies in Tally; the second keeps its full name.
    const [c] = await add(firmName(tallyName)).catch((e) => { if (pgError(e) === "23505" && firmName(tallyName) !== tallyName) return add(tallyName); throw e; }).catch(nameTaken);
    id = c!.id;
    await audit(db, user, "company.created", id, { name: firmName(tallyName), from: "Tally" });
  }
  await enqueueSync({ id: id!, connectorId, tallyName, tallyGuid: link.tallyGuid }, user.id);
  await adoptInvoices();
  return id!;
}

/** A connector said what is open in Tally: links companies that lost their connector, and fills in a missing GSTIN. */
export async function learnFromTally(connectorId: string, status: ConnectorStatus) {
  let changed = false;
  for (const t of status.companies) {
    if (!t.guid) continue;
    const linked = await db.update(companies).set({ connectorId, tallyName: t.name }).where(and(eq(companies.tallyGuid, t.guid), isNull(companies.connectorId))).returning({ id: companies.id });
    const filled = t.gstin && isValidGstin(t.gstin)
      ? await db.update(companies).set({ gstin: t.gstin }).where(and(eq(companies.tallyGuid, t.guid), eq(companies.gstin, ""), eq(companies.stateCode, t.gstin.slice(0, 2)))).returning({ id: companies.id }) : [];
    changed ||= linked.length + filled.length > 0;
  }
  if (changed) await adoptInvoices();
}

/** Its invoices stay unless asked otherwise: adding the company again finds them. Nothing changes in Tally. */
export async function deleteCompany(id: string, withInvoices: boolean, user: SessionUser) {
  await db.transaction(async (tx) => {
    // The lock keeps new postings for this company out until it is gone.
    const [c] = await tx.select().from(companies).where(eq(companies.id, id)).for("update");
    if (!c) throw new HttpError(404, "This company doesn't exist.");
    const mine = eq(invoices.companyId, id);
    const [busy] = await tx.select({ n: count() }).from(invoices).where(and(mine, eq(invoices.status, "posting")));
    if (busy!.n) throw new HttpError(409, `${busy!.n === 1 ? "An invoice" : `${busy!.n} invoices`} of ${c.name} ${busy!.n === 1 ? "is" : "are"} on the way to Tally. Cancel or wait, then delete the company.`, "LOCKED");
    await tx.delete(jobs).where(or(eq(jobs.companyId, id), withInvoices ? inArray(jobs.invoiceId, tx.select({ id: invoices.id }).from(invoices).where(mine)) : undefined));
    const [n] = await tx.select({ n: count() }).from(invoices).where(mine);
    if (withInvoices) await tx.delete(invoices).where(mine);
    else {
      // Picks point into this company's ledgers and items, so they go with it.
      await tx.update(invoices).set({ status: "needs_review", mapping: emptyMapping(), postError: null }).where(and(mine, inArray(invoices.status, ["ready", "failed", "needs_review"])));
      await tx.update(invoices).set({ companyId: null, version: sql`${invoices.version} + 1`, updatedAt: new Date() }).where(mine);
    }
    await tx.delete(companies).where(eq(companies.id, id));
    await audit(tx, user, "company.deleted", id, { name: c.name, invoices: n!.n, invoicesDeleted: withInvoices });
  });
}

/** Its companies stay, and link themselves again when a new connector finds them open in Tally. */
export async function deleteConnector(id: string, user: SessionUser) {
  await db.transaction(async (tx) => {
    const [k] = await tx.select().from(connectors).where(eq(connectors.id, id)).for("update");
    if (!k) throw new HttpError(404, "This connector doesn't exist.");
    const [busy] = await tx.select({ n: count() }).from(jobs).where(and(eq(jobs.connectorId, id), eq(jobs.type, "post_voucher"), inArray(jobs.status, ["queued", "sent"])));
    if (busy!.n) throw new HttpError(409, `${busy!.n === 1 ? "An invoice is" : `${busy!.n} invoices are`} waiting for this connector. Cancel the posting or wait, then delete it.`, "LOCKED");
    await tx.delete(jobs).where(eq(jobs.connectorId, id));
    await tx.update(companies).set({ connectorId: null }).where(eq(companies.connectorId, id));
    await tx.delete(connectors).where(eq(connectors.id, id));
    await audit(tx, user, "connector.deleted", id, { name: k.name });
  });
}
