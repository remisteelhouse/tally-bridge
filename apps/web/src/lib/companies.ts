import { companies, connectors, db } from "@/db";
import { companySettingsSchema, isValidGstin, STATES } from "@tally-bridge/shared";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { HttpError, pgError } from "./errors";
import { isOnline } from "./jobs";

const gstin = z.string().trim().toUpperCase().refine((g) => !g || isValidGstin(g), "This GSTIN fails its check digit");
export const companyInput = z.object({
  name: z.string().trim().min(1).max(200), gstin, stateCode: z.string().refine((s) => !!STATES[s], "Choose a state"),
  connectorId: z.uuid().nullable(), tallyName: z.string().trim().max(300).nullable(), settings: companySettingsSchema,
});
export async function listCompanies() {
  const rows = await db.select({ company: companies, connector: connectors }).from(companies).leftJoin(connectors, eq(connectors.id, companies.connectorId)).orderBy(companies.name);
  return rows.map(({ company, connector }) => ({ ...company, connectorOnline: connector ? isOnline(connector) : false,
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
