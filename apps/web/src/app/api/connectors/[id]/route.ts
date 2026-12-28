import { connectors, db } from "@/db";
import { newToken, sha256 } from "@/lib/auth";
import { deleteConnector } from "@/lib/companies";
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
export const DELETE = route("admin", async ({ params, user }) => deleteConnector(params.id!, user));
