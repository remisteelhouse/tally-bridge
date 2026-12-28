import type { Role } from "@/db";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { HttpError, pgError } from "./errors";
import { allows, SESSION_COOKIE, userForToken, type SessionUser } from "./auth";

type Ctx = { req: NextRequest; user: SessionUser; params: Record<string, string> };
type RouteCtx = { params: Promise<Record<string, string>> };

/** SameSite cookies stop most cross-site posts; this stops the rest. */
export function checkOrigin(req: NextRequest) {
  if (req.method === "GET" || req.method === "HEAD") return;
  const origin = req.headers.get("origin");
  const ok = origin && ((process.env.APP_URL && origin === new URL(process.env.APP_URL).origin) || new URL(origin).host === req.headers.get("host"));
  if (!ok) throw new HttpError(403, "Request came from another site.");
}
export function fail(e: unknown): NextResponse {
  if (e instanceof HttpError) return NextResponse.json({ error: e.message, code: e.code, ...e.extra }, { status: e.status });
  if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).slice(0, 3).join("; "), code: "INVALID" }, { status: 400 });
  if (e instanceof SyntaxError) return NextResponse.json({ error: "The request wasn't valid JSON.", code: "INVALID" }, { status: 400 });
  // Foreign key: what this refers to was deleted a moment ago.
  if (pgError(e) === "23503") return NextResponse.json({ error: "Something this uses was just deleted. Reload the page.", code: "GONE" }, { status: 409 });
  console.error(JSON.stringify({ level: "error", msg: "Request failed", error: e instanceof Error ? e.stack : String(e) }));
  return NextResponse.json({ error: "Something went wrong on the server. Try again.", code: "INTERNAL" }, { status: 500 });
}
export function route(role: Role, fn: (c: Ctx) => Promise<unknown>) {
  return async (req: NextRequest, ctx: RouteCtx): Promise<Response> => {
    try {
      checkOrigin(req);
      const user = await userForToken(req.cookies.get(SESSION_COOKIE)?.value);
      if (!user) throw new HttpError(401, "Sign in to continue.", "SIGNED_OUT");
      if (!allows(user.role, role)) throw new HttpError(403, "Your role doesn't allow this. Ask an administrator.");
      const params = (await ctx.params) ?? {};
      if (params.id && !z.uuid().safeParse(params.id).success) throw new HttpError(404, "Not found.");
      const out = await fn({ req, user, params });
      return out instanceof Response ? out : NextResponse.json(out ?? { ok: true }, { headers: { "Cache-Control": "no-store" } });
    } catch (e) { return fail(e); }
  };
}
export { audit, HttpError, pgError } from "./errors";
