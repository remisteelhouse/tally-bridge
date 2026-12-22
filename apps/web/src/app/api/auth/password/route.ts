import { db, users } from "@/db";
import { checkPassword, endOtherSessions, hashPassword, SESSION_COOKIE } from "@/lib/auth";
import { audit, HttpError, route } from "@/lib/http";
import { eq } from "drizzle-orm";
import { z } from "zod";
const body = z.object({ current: z.string().max(200), next: z.string().min(10, "Use at least 10 characters").max(200) });
export const POST = route("viewer", async ({ req, user }) => {
  const { current, next } = body.parse(await req.json());
  const [u] = await db.select().from(users).where(eq(users.id, user.id));
  if (!(await checkPassword(current, u!.passwordHash))) throw new HttpError(400, "Your current password is wrong.");
  await db.update(users).set({ passwordHash: await hashPassword(next) }).where(eq(users.id, user.id));
  await endOtherSessions(user.id, req.cookies.get(SESSION_COOKIE)!.value);
  await audit(db, user, "user.password_changed", user.id);
});
