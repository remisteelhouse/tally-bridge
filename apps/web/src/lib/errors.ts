import { auditLog, db, type Tx } from "@/db";
import type { SessionUser } from "./auth";

// Kept free of Next imports: the standalone server uses this file too.
export class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly code = "ERROR", readonly extra?: Record<string, unknown>) { super(message); }
}
export const audit = (tx: Tx | typeof db, user: SessionUser | null, action: string, entityId?: string, detail?: Record<string, unknown>) =>
  tx.insert(auditLog).values({ userId: user?.id ?? null, who: user?.name ?? "System", action, entityId: entityId ?? null, detail: detail ?? null });

export const pgError = (e: unknown): string | undefined => {
  for (let x = e as { code?: string; cause?: unknown } | undefined; x; x = x.cause as typeof x) if (typeof x.code === "string" && /^\d{5}$/.test(x.code)) return x.code;
  return undefined;
};
