import { auditLog, db } from "@/db";
import { route } from "@/lib/http";
import { and, desc, eq, lt } from "drizzle-orm";
import { z } from "zod";
const query = z.object({ entity: z.string().max(100).optional(), before: z.coerce.number().int().optional() });
export const GET = route("viewer", async ({ req, user }) => {
  const f = query.parse(Object.fromEntries(req.nextUrl.searchParams));
  // Everyone may see one invoice's history; the whole log is for administrators.
  if (!f.entity && user.role !== "admin") return [];
  return db.select().from(auditLog).where(and(f.entity ? eq(auditLog.entityId, f.entity) : undefined, f.before ? lt(auditLog.id, f.before) : undefined)).orderBy(desc(auditLog.id)).limit(100);
});
