"use client";
import useSWR, { type SWRConfiguration } from "swr";

export class ApiError extends Error { constructor(message: string, readonly code: string, readonly body: Record<string, unknown>) { super(message); } }
export async function api<T = unknown>(url: string, init?: { method?: string; json?: unknown; form?: FormData }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method: init?.method ?? (init?.json !== undefined || init?.form ? "POST" : "GET"), ...(init?.json !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.json) } : init?.form ? { body: init.form } : {}) });
  } catch { throw new ApiError("Can't reach the server. Check your internet connection.", "OFFLINE", {}); }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401 && body.code === "SIGNED_OUT") location.assign("/login");
  if (!res.ok) throw new ApiError(typeof body.error === "string" ? body.error : "Something went wrong. Try again.", String(body.code ?? ""), body);
  return body as T;
}
export const useApi = <T,>(url: string | null, config?: SWRConfiguration<T>) => useSWR<T, ApiError>(url, (u: string) => api<T>(u), config);
export async function waitForJob<T>(id: string): Promise<T> {
  for (let n = 0; n < 200; n++) {
    const j = await api<{ status: string; result: T; error: { message: string } | null }>(`/api/jobs/${id}`);
    if (j.status === "succeeded") return j.result;
    if (j.status === "failed" || j.status === "cancelled") throw new ApiError(j.error?.message ?? "It was cancelled.", "JOB", {});
    await new Promise((r) => setTimeout(r, 900));
  }
  throw new ApiError("Tally is taking long. Check it later.", "TIMEOUT", {});
}
