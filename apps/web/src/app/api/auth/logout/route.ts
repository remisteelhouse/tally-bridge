import { endSession, SESSION_COOKIE } from "@/lib/auth";
import { route } from "@/lib/http";
import { NextResponse } from "next/server";
export const POST = route("viewer", async ({ req }) => {
  await endSession(req.cookies.get(SESSION_COOKIE)!.value);
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(SESSION_COOKIE);
  return res;
});
