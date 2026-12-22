import { companies, connectors, db } from "@/db";
import { newToken, sha256 } from "@/lib/auth";
import { audit, HttpError, route } from "@/lib/http";
import { and, eq, isNull } from "drizzle-orm";
/** A new token; the old one stops working. */
export const POST = route("admin", async ({ params, user }) => {
  const token = newToken();
  const done = await db.update(connectors).set({ tokenHash: sha256(token) }).where(and(eq(connectors.id, params.id!), isNull(connectors.revokedAt))).returning({ id: connectors.id });
  if (!done.length) throw new HttpError(404, "This connector doesn't exist.");
  await audit(db, user, "connector.token_replaced", params.id);
  return { token };
});
export const DELETE = route("admin", async ({ params, user }) => {
  const used = await db.select({ name: companies.name }).from(companies).where(eq(companies.connectorId, params.id!));
  if (used.length) throw new HttpError(409, `${used.map((u) => u.name).join(", ")} still use this connector. Link them to another one first.`);
  await db.update(connectors).set({ revokedAt: new Date(), lastSeenAt: null }).where(eq(connectors.id, params.id!));
  await audit(db, user, "connector.removed", params.id);
});
