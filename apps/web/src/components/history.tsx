"use client";
import { useApi } from "@/lib/client";
import { when } from "./ui";
const TEXT: Record<string, string> = {
  "invoice.uploaded": "Uploaded", "invoice.saved": "Edited", "invoice.post_requested": "Sent to Tally", "invoice.posted": "Saved in Tally", "invoice.post_failed": "Tally posting failed", "invoice.post_cancelled": "Posting cancelled",
  "invoice.reopened": "Reopened", "invoice.discarded": "Discarded", "invoice.deleted": "Invoice deleted", "company.deleted": "Company deleted", "connector.deleted": "Connector deleted", "invoice.read_again": "Read again with AI", "user.signed_in": "Signed in", "user.created": "User added", "user.updated": "User changed", "user.password_changed": "Password changed",
  "company.created": "Company added", "company.updated": "Company changed", "connector.created": "Connector added", "connector.removed": "Connector removed", "connector.token_replaced": "Connector token replaced", "master.created": "Created in Tally",
};
export type Entry = { id: number; at: string; who: string; action: string; entityId: string | null; detail: Record<string, unknown> | null };
export const actionText = (a: string) => TEXT[a] ?? a;
export function detailText(e: Entry): string {
  const d = e.detail ?? {};
  return [d.piNumber, d.name, d.email, d.voucherNumber && `Voucher ${d.voucherNumber}`, d.message, d.allowDuplicate === true && "as a second voucher"].filter((x): x is string => typeof x === "string" && !!x).join(", ");
}
export function History({ id, version }: { id: string; version: number }) {
  const { data } = useApi<Entry[]>(`/api/audit?entity=${id}&v=${version}`, { keepPreviousData: true });
  if (!data?.length) return null;
  return <details className="card px-4 py-3"><summary className="font-semibold">History</summary><ul className="mt-2 divide-y divide-line">{data.map((e) => <li key={e.id} className="flex flex-wrap justify-between gap-x-4 py-2"><span>{actionText(e.action)}{e.action === "invoice.post_failed" && <span className="text-mute">: {detailText(e)}</span>}</span><span className="text-sm text-mute">{e.who}, {when(e.at)}</span></li>)}</ul></details>;
}
