import { companies, db } from "@/db";
import { companyInput, listCompanies, nameTaken, tallyGuidFor } from "@/lib/companies";
import { audit, route } from "@/lib/http";
import { adoptInvoices } from "@/lib/invoices";
import { enqueueSync } from "@/lib/jobs";
export const GET = route("viewer", async () => listCompanies());
export const POST = route("admin", async ({ req, user }) => {
  const input = companyInput.parse(await req.json());
  const [c] = await db.insert(companies).values({ ...input, tallyGuid: await tallyGuidFor(input.connectorId, input.tallyName) }).returning().catch(nameTaken);
  await audit(db, user, "company.created", c!.id, { name: c!.name });
  if (c!.connectorId && c!.tallyName) await enqueueSync({ id: c!.id, connectorId: c!.connectorId, tallyName: c!.tallyName, tallyGuid: c!.tallyGuid }, user.id);
  await adoptInvoices();
  return { id: c!.id };
});
