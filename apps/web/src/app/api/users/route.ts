import { db, users } from "@/db";
import { hashPassword } from "@/lib/auth";
import { audit, HttpError, pgError, route } from "@/lib/http";
import { z } from "zod";
export const GET = route("admin", async () => db.select({ id: users.id, email: users.email, name: users.name, role: users.role, disabled: users.disabled }).from(users).orderBy(users.name));
const body = z.object({ email: z.email().trim().toLowerCase(), name: z.string().trim().min(1).max(100), role: z.enum(["admin", "operator", "viewer"]), password: z.string().min(10, "Use at least 10 characters").max(200) });
export const POST = route("admin", async ({ req, user }) => {
  const { password, ...b } = body.parse(await req.json());
  try {
    const [u] = await db.insert(users).values({ ...b, passwordHash: await hashPassword(password) }).returning({ id: users.id });
    await audit(db, user, "user.created", u!.id, { email: b.email, role: b.role });
    return { id: u!.id };
  } catch (e) { if (pgError(e) === "23505") throw new HttpError(409, "There is already a user with this email."); throw e; }
});
