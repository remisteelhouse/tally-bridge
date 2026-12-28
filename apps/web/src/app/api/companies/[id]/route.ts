import { companies, db, masters, memories } from "@/db";
import { companyInput, deleteCompany, nameTaken, tallyGuidFor } from "@/lib/companies";
import { audit, HttpError, route } from "@/lib/http";
import { adoptInvoices, refreshOpenInvoices } from "@/lib/invoices";
import { enqueueSync } from "@/lib/jobs";
import { eq } from "drizzle-orm";
export const PATCH = route("admin", async ({ req, params, user }) => {
  const input = companyInput.parse(await req.json());
  const [old] = await db.select().from(companies).where(eq(companies.id, params.id!));
  if (!old) throw new HttpError(404, "This company doesn't exist.");
  const sameLink = old.connectorId === input.connectorId && old.tallyName === input.tallyName;
  const seen = await tallyGuidFor(input.connectorId, input.tallyName);
  const tallyGuid = seen ?? (sameLink ? old.tallyGuid : null);
  // Another set of books has other masters: nothing learned from the old ones applies.
  const otherBooks = old.tallyGuid && tallyGuid ? old.tallyGuid !== tallyGuid : old.tallyName !== input.tallyName && !!old.tallyName;
  await db.transaction(async (tx) => {
    await tx.update(companies).set({ ...input, tallyGuid, ...(otherBooks ? { mastersSyncedAt: null, settings: { ...input.settings, voucherTypeGuid: null, salesInterGuid: null, salesIntraGuid: null, roundOffGuid: null, godownGuid: null } } : {}) }).where(eq(companies.id, old.id));
    if (otherBooks) { await tx.delete(masters).where(eq(masters.companyId, old.id)); await tx.delete(memories).where(eq(memories.companyId, old.id)); }
    await audit(tx, user, "company.updated", old.id, { name: input.name, optionalVoucher: input.settings.optionalVoucher, tallyName: input.tallyName });
  }).catch(nameTaken);
  if (input.connectorId && input.tallyName && (otherBooks || !old.mastersSyncedAt || !sameLink)) await enqueueSync({ id: old.id, connectorId: input.connectorId, tallyName: input.tallyName, tallyGuid }, user.id);
  await adoptInvoices();
  await refreshOpenInvoices(old.id);
});
export const DELETE = route("admin", async ({ req, params, user }) => deleteCompany(params.id!, req.nextUrl.searchParams.get("invoices") === "delete", user));
