"use client";
import type { InvoiceStatus } from "@/db/schema";
import { api } from "@/lib/client";
import { useSWRConfig } from "swr";
import { Confirm } from "./ui";
export function DeleteInvoice({ invoice: i, onClose, onDone }: { invoice: { id: string; status: InvoiceStatus; piNumber: string; fileName: string }; onClose: () => void; onDone: () => void }) {
  const { mutate } = useSWRConfig();
  // Lists kept from before still hold it.
  const forget = () => mutate((k) => typeof k === "string" && k.startsWith("/api/invoices?"), undefined, { revalidate: true });
  return <Confirm title={`Delete ${i.piNumber || i.fileName}?`} action="Delete invoice" onClose={onClose} onConfirm={async () => { await api(`/api/invoices/${i.id}`, { method: "DELETE" }); void forget(); onDone(); }}>
    <p>The invoice and its PDF are deleted for good.{i.status === "posted" ? " The voucher stays in Tally; delete it there if it is wrong." : " Nothing changes in Tally."}</p></Confirm>;
}
