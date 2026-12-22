import { db, users } from "@/db";
import { checkPassword, createSession, DUMMY_HASH, SESSION_COOKIE } from "@/lib/auth";
import { audit, checkOrigin, fail, HttpError } from "@/lib/http";
import { eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

const tries = new Map<string, { n: number; until: number }>();
const WINDOW = 15 * 60_000;
const body = z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().max(200) });

export async function POST(req: NextRequest) {
  try {
    checkOrigin(req);
    const { email, password } = body.parse(await req.json());
    const now = Date.now();
    for (const [k, v] of tries) if (v.until < now) tries.delete(k);
    // Counted per account: addresses in proxy headers can be forged.
    const t = tries.get(email) ?? { n: 0, until: now + WINDOW };
    if (t.n >= 10) throw new HttpError(429, "Too many attempts. Wait 15 minutes and try again.");
    tries.set(email, { ...t, n: t.n + 1 });
    const [u] = await db.select().from(users).where(eq(users.email, email));
    if (!(await checkPassword(password, u?.passwordHash ?? DUMMY_HASH)) || !u || u.disabled) throw new HttpError(401, "Email or password is wrong.");
    tries.delete(email);
    const s = await createSession(u.id);
    await audit(db, u, "user.signed_in", u.id);
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, s.token, { httpOnly: true, sameSite: "lax", secure: process.env.APP_URL?.startsWith("https://") ?? false, path: "/", expires: s.expires });
    return res;
  } catch (e) { return fail(e); }
}
