import { db, users } from "@/db";
import { endOtherSessions, hashPassword } from "@/lib/auth";
import { audit, HttpError, route } from "@/lib/http";
import { eq } from "drizzle-orm";
import { z } from "zod";
const body = z.object({ role: z.enum(["admin", "operator", "viewer"]).optional(), disabled: z.boolean().optional(), password: z.string().min(10, "Use at least 10 characters").max(200).optional() });
export const PATCH = route("admin", async ({ req, params, user }) => {
  const { password, ...b } = body.parse(await req.json());
  // Guarantees that at least one administrator is always left.
  if (params.id === user.id && (b.disabled || (b.role && b.role !== "admin"))) throw new HttpError(409, "You can't remove your own administrator access.");
  const done = await db.update(users).set({ ...b, ...(password ? { passwordHash: await hashPassword(password) } : {}) }).where(eq(users.id, params.id!)).returning({ id: users.id });
  if (!done.length) throw new HttpError(404, "This user doesn't exist.");
  if (password || b.disabled) await endOtherSessions(params.id!);
  await audit(db, user, "user.updated", params.id, { ...b, passwordReset: !!password });
});
