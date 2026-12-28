import { connectors, db } from "@/db";
import { newToken, sha256 } from "@/lib/auth";
import { audit, route } from "@/lib/http";
import { isOnline } from "@/lib/jobs";
import { isNull } from "drizzle-orm";
import { z } from "zod";
export const GET = route("viewer", async () => (await db.select().from(connectors).where(isNull(connectors.revokedAt)).orderBy(connectors.createdAt))
  .map((c) => ({ id: c.id, name: c.name, hostname: c.hostname, version: c.version, online: isOnline(c), status: isOnline(c) ? c.status : null, known: c.status?.companies ?? [] })));
export type ConnectorRow = { id: string; name: string; hostname: string | null; version: string | null; online: boolean; status: import("@tally-bridge/shared").ConnectorStatus | null; known: import("@tally-bridge/shared").TallyCompany[] };
export const POST = route("admin", async ({ req, user }) => {
  const { name } = z.object({ name: z.string().trim().min(1).max(100) }).parse(await req.json());
  const token = newToken();
  const [c] = await db.insert(connectors).values({ name, tokenHash: sha256(token) }).returning();
  await audit(db, user, "connector.created", c!.id, { name });
  return { id: c!.id, token };
});
