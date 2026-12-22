import { db, sessions, users, type Role } from "@/db";
import { and, eq, gt, lt, ne } from "drizzle-orm";
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";

const scrypt = (pw: string, salt: Buffer, len: number, o: ScryptOptions) => new Promise<Buffer>((ok, no) => scryptCb(pw, salt, len, o, (e, k) => (e ? no(e) : ok(k))));
const COST = { N: 2 ** 15, r: 8, p: 3, maxmem: 128 * 1024 * 1024 };
export const SESSION_COOKIE = "tb_session";
const SESSION_DAYS = 14;

export const sha256 = (v: string | Uint8Array) => createHash("sha256").update(v).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64")}$${(await scrypt(pw.normalize("NFKC"), salt, 32, COST)).toString("base64")}`;
}
export async function checkPassword(pw: string, stored: string): Promise<boolean> {
  const [, salt = "", hash = ""] = stored.split("$");
  const want = Buffer.from(hash, "base64");
  const got = await scrypt(pw.normalize("NFKC"), Buffer.from(salt, "base64"), 32, COST);
  return want.length === got.length && timingSafeEqual(want, got);
}
// Compared against when the email is unknown, so both cases take as long.
export const DUMMY_HASH = `scrypt$${Buffer.alloc(16).toString("base64")}$${Buffer.alloc(32).toString("base64")}`;

export type SessionUser = { id: string; name: string; email: string; role: Role };
export async function createSession(userId: string): Promise<{ token: string; expires: Date }> {
  const token = newToken(), expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
  await db.insert(sessions).values({ tokenHash: sha256(token), userId, expiresAt: expires });
  return { token, expires };
}
export async function userForToken(token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  const [u] = await db.select({ id: users.id, name: users.name, email: users.email, role: users.role }).from(sessions).innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date()), eq(users.disabled, false)));
  return u ?? null;
}
export const endSession = (token: string) => db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
export const endOtherSessions = (userId: string, keep?: string) =>
  db.delete(sessions).where(keep ? and(eq(sessions.userId, userId), ne(sessions.tokenHash, sha256(keep))) : eq(sessions.userId, userId));

const RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };
export const allows = (role: Role, needed: Role) => RANK[role] >= RANK[needed];
