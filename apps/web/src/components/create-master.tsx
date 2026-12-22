"use client";
import { api, useApi, waitForJob } from "@/lib/client";
import { financialYear, STATES, stateName, stripCount, todayIST, type InvoiceData, type Master } from "@tally-bridge/shared";
import { useState } from "react";
import { Button, Dialog, Field, Notice } from "./ui";

export type CreateTarget = { type: "party" } | { type: "item"; index: number } | { type: "charge"; index: number };
/** Adds a missing customer, item or charge ledger to Tally without leaving the invoice. */
export function CreateMaster({ target, inv, companyId, partyGroup, onDone, onClose }: { target: CreateTarget; inv: InvoiceData; companyId: string; partyGroup: string; onDone: (guid: string) => void; onClose: () => void }) {
  const line = target.type === "item" ? inv.lines[target.index] : undefined;
  const item = target.type === "item";
  const [name, setName] = useState(item ? stripCount(line!.description).replace(/\s+/g, " ").trim() : target.type === "party" ? inv.buyer.name : (inv.charges[target.index]?.description.split("@")[0] ?? "").trim());
  const [parent, setParent] = useState(target.type === "party" ? partyGroup : target.type === "charge" ? "Indirect Incomes" : "");
  const [unit, setUnit] = useState("");
  const [hsn, setHsn] = useState(line?.hsn ?? "");
  const [rate, setRate] = useState(String(inv.taxes.filter((t) => t.kind !== "CESS").reduce((a, t) => a + Number(t.rate), 0) || ""));
  const [state, setState] = useState(inv.buyer.gstin.slice(0, 2) || inv.placeOfSupply);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  type List = { rows: { name: string }[] };
  const groups = useApi<List>(`/api/companies/${companyId}/masters?kind=${item ? "stock_group" : "group"}`).data?.rows ?? [];
  const units = useApi<List>(item ? `/api/companies/${companyId}/masters?kind=unit` : null).data?.rows ?? [];
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    const applicableFrom = financialYear(inv.date || todayIST()).from;
    try {
      const { jobId } = await api<{ jobId: string }>(`/api/companies/${companyId}/masters`, { json: item
        ? { kind: "stock_item", name, parent, unit, hsn, gstRate: rate || null, applicableFrom }
        : { kind: "ledger", name, parent, applicableFrom, party: target.type === "party" ? { address: inv.buyer.address.split("\n").filter(Boolean), gstin: inv.buyer.gstin, state: stateName(state) ?? "" } : null } });
      onDone((await waitForJob<{ master: Master }>(jobId)).master.guid);
    } catch (x) { setError((x as Error).message); setBusy(false); }
  };
  return <Dialog title={item ? "Create stock item in Tally" : target.type === "party" ? "Create customer in Tally" : "Create ledger in Tally"} onClose={onClose}>
    <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
      <Field label="Name" className="sm:col-span-2">{(id) => <input id={id} className="input" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label="Group">{(id) => <select id={id} className="input" required={!item} value={parent} onChange={(e) => setParent(e.target.value)}><option value="">{item ? "Primary" : "Choose"}</option>{[...new Set([...(parent ? [parent] : []), ...groups.map((g) => g.name)])].map((g) => <option key={g}>{g}</option>)}</select>}</Field>
      {item ? <>
        <Field label="Unit">{(id) => <select id={id} className="input" required value={unit} onChange={(e) => setUnit(e.target.value)}><option value="">Choose</option>{units.map((u) => <option key={u.name}>{u.name}</option>)}</select>}</Field>
        <Field label="HSN">{(id) => <input id={id} className="input" inputMode="numeric" pattern="\d{4,8}" value={hsn} onChange={(e) => setHsn(e.target.value)} />}</Field>
        <Field label="GST %">{(id) => <input id={id} className="input" inputMode="decimal" pattern="\d+(\.\d+)?" value={rate} onChange={(e) => setRate(e.target.value)} />}</Field>
      </> : target.type === "party" && <>
        <Field label="State">{(id) => <select id={id} className="input" required value={state} onChange={(e) => setState(e.target.value)}><option value="">Choose</option>{Object.entries(STATES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select>}</Field>
        <p className="text-sm text-mute sm:col-span-2">{inv.buyer.gstin ? `GSTIN ${inv.buyer.gstin}` : "No GSTIN on the invoice, so this will be an unregistered customer."}</p>
      </>}
      {error && <div className="sm:col-span-2"><Notice tone="bad">{error}</Notice></div>}
      <div className="flex justify-end gap-2 sm:col-span-2"><Button onClick={onClose}>Cancel</Button><Button look="primary" type="submit" disabled={busy}>{busy ? "Creating in Tally" : "Create"}</Button></div>
    </form>
  </Dialog>;
}
