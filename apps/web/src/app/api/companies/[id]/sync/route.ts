import { companies, connectors, db } from "@/db";
import { HttpError, route } from "@/lib/http";
import { enqueueSync, isOnline } from "@/lib/jobs";
import { eq } from "drizzle-orm";
export const POST = route("operator", async ({ params, user }) => {
  const [c] = await db.select().from(companies).where(eq(companies.id, params.id!));
  if (!c?.connectorId || !c.tallyName) throw new HttpError(422, "Link this company to Tally first.");
  const [k] = await db.select().from(connectors).where(eq(connectors.id, c.connectorId));
  if (!k || !isOnline(k)) throw new HttpError(409, "The Tally computer is offline.");
  await enqueueSync({ id: c.id, connectorId: c.connectorId, tallyName: c.tallyName, tallyGuid: c.tallyGuid }, user.id);
});
