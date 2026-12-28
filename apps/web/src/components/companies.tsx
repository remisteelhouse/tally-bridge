"use client";
import type { ConnectorRow } from "@/app/api/connectors/route";
import { api, ApiError, useApi } from "@/lib/client";
import type { CompanyRow } from "@/lib/companies";
import { companySettingsSchema, findStateCode, STATES, type CompanySettings, type TallyCompany } from "@tally-bridge/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Picker } from "./picker";
import { Button, Confirm, Field, Loading, Notice, Online, PageTitle, when } from "./ui";

export function CompanyList({ admin, canEdit }: { admin: boolean; canEdit: boolean }) {
  const { data, mutate } = useApi<CompanyRow[]>("/api/companies", { refreshInterval: 4000 });
  const [msg, setMsg] = useState<{ tone: "good" | "bad"; text: string } | null>(null);
  const [doomed, setDoomed] = useState<CompanyRow | null>(null);
  const sync = async (c: CompanyRow) => { try { await api(`/api/companies/${c.id}/sync`, { method: "POST" }); setMsg({ tone: "good", text: `Reading ${c.name}'s ledgers and items from Tally.` }); } catch (e) { setMsg({ tone: "bad", text: (e as Error).message }); } void mutate(); };
  return <><PageTitle action={admin && <Link href="/companies/new" className="rounded border border-navy bg-navy px-3.5 py-2 font-semibold text-white hover:bg-navy-deep">Add company</Link>}>Companies</PageTitle>
    {msg && <div className="mb-4"><Notice tone={msg.tone}>{msg.text}</Notice></div>}
    {!data ? <Loading /> : !data.length ? <p className="card px-4 py-10 text-center text-mute">No companies yet.</p> : <ul className="grid gap-3">{data.map((c) => <li key={c.id} className="card flex flex-wrap items-center gap-x-8 gap-y-3 p-4">
      <div className="min-w-0 flex-1 basis-56"><p className="text-lg font-semibold">{c.name}</p><p className="text-mute">{c.gstin || "No GSTIN"}</p></div>
      <div className="basis-64"><Online on={c.openInTally}>{!c.tallyName ? "Not linked to Tally" : c.openInTally ? `Open in Tally as ${c.tallyName}` : c.connectorOnline ? `${c.tallyName} isn't open in Tally` : "Tally computer offline"}</Online><p className="text-sm text-mute">Ledgers and items read: {when(c.mastersSyncedAt)}</p>
        {!c.settings.voucherTypeGuid && c.mastersSyncedAt && <p className="text-sm text-warn">Choose a voucher type before posting.</p>}</div>
      <div className="flex gap-2">{canEdit && <Button small disabled={!c.openInTally} onClick={() => sync(c)}>Sync now</Button>}{admin && <Link href={`/companies/${c.id}`} className="rounded border border-field px-2.5 py-1 text-sm font-semibold hover:bg-wash">Settings</Link>}{admin && <Button small look="danger" aria-label={`Delete ${c.name}`} onClick={() => setDoomed(c)}>Delete</Button>}</div></li>)}</ul>}
    {doomed && <DeleteCompany company={doomed} onClose={() => setDoomed(null)} onDone={() => { setDoomed(null); void mutate(); }} />}</>;
}

function DeleteCompany({ company: c, onClose, onDone }: { company: CompanyRow; onClose: () => void; onDone: () => void }) {
  const [all, setAll] = useState(false), n = c.invoiceCount, what = n === 1 ? "its invoice" : `its ${n} invoices`;
  return <Confirm title={`Delete ${c.name}?`} action={all ? `Delete company and ${n === 1 ? "1 invoice" : `${n} invoices`}` : "Delete company"} onClose={onClose} onConfirm={async () => { await api(`/api/companies/${c.id}${all ? "?invoices=delete" : ""}`, { method: "DELETE" }); onDone(); }}>
    <p>Its settings and remembered picks are deleted. Nothing changes in Tally.{n > 0 && !all && ` ${n === 1 ? "Its invoice stays" : `Its ${n} invoices stay`} here without a company.`}</p>
    {n > 0 && <label className="flex gap-3"><input type="checkbox" className="mt-1 size-4" checked={all} onChange={(e) => setAll(e.target.checked)} /><span>Also delete {what} for good, PDFs included</span></label>}</Confirm>;
}

/** Adding a company is choosing one that is open in Tally. */
export function AddCompany() {
  const router = useRouter();
  const { data: list, mutate } = useApi<CompanyRow[]>("/api/companies");
  const { data: connectors } = useApi<ConnectorRow[]>("/api/connectors", { refreshInterval: 3000 });
  const [busy, setBusy] = useState(""), [error, setError] = useState(""), [form, setForm] = useState<{ start: Form; note: string } | null>(null);
  if (form) return <CompanyForm id="new" start={form.start} note={form.note} />;
  if (!list || !connectors) return <Loading />;
  const found = connectors.flatMap((k) => k.known.map((t) => ({ k, t, id: `${k.id} ${t.name}` })));
  const added = (k: ConnectorRow, t: TallyCompany) => list.find((c) => c.connectorId === k.id && (c.tallyName === t.name || (!!t.guid && c.tallyGuid === t.guid)));
  const add = async (k: ConnectorRow, t: TallyCompany) => {
    setBusy(`${k.id} ${t.name}`); setError("");
    try { const r = await api<{ id: string }>("/api/companies/from-tally", { json: { connectorId: k.id, tallyName: t.name } }); await mutate(); router.push(`/companies/${r.id}`); }
    catch (e) {
      if ((e as ApiError).code === "NEEDS_STATE") setForm({ start: { ...blank, name: String((e as ApiError).body.name ?? t.name), connectorId: k.id, tallyName: t.name }, note: (e as Error).message });
      else setError((e as Error).message);
      setBusy("");
    }
  };
  return <div className="mx-auto max-w-3xl"><PageTitle action={<Button onClick={() => setForm({ start: blank, note: "" })}>Enter by hand</Button>}>Add company</PageTitle>
    {error && <div className="mb-4"><Notice tone="bad">{error}</Notice></div>}
    {!found.length ? <div className="card px-4 py-10 text-center text-mute"><p>{connectors.length ? "No company found in Tally yet. Open TallyBridge and your company on the Tally computer; it appears here by itself." : "First connect the Tally computer."}</p>{!connectors.length && <Link className="mt-3 inline-block font-semibold text-navy underline" href="/connectors">Add a connector</Link>}</div>
      : <><p className="mb-4 text-mute">These companies are in Tally. Choose one and its details are filled in.</p><ul className="grid gap-3">{found.map(({ k, t, id }) => { const has = added(k, t), state = t.state || STATES[t.gstin?.slice(0, 2) ?? ""];
        return <li key={id} className="card flex flex-wrap items-center gap-x-8 gap-y-3 p-4"><div className="min-w-0 flex-1 basis-56"><p className="text-lg font-semibold">{t.name}</p><p className="text-sm text-mute">{[t.gstin, state && (STATES[findStateCode(state) ?? ""] ?? state), connectors.length > 1 && k.name].filter(Boolean).join(", ")}</p></div>
          {has ? <Link href={`/companies/${has.id}`} className="font-semibold text-navy hover:underline">Added. Open settings</Link> : <Button look="primary" disabled={!!busy} aria-label={`Add ${t.name}`} onClick={() => add(k, t)}>{busy === id ? "Adding" : "Add"}</Button>}</li>; })}</ul></>}
  </div>;
}

type Form = { name: string; gstin: string; stateCode: string; connectorId: string | null; tallyName: string | null; settings: CompanySettings };
const blank: Form = { name: "", gstin: "", stateCode: "", connectorId: null, tallyName: null, settings: companySettingsSchema.parse({}) };
const toForm = ({ name, gstin, stateCode, connectorId, tallyName, settings }: CompanyRow): Form => ({ name, gstin, stateCode, connectorId, tallyName, settings });

export function CompanyForm({ id, start = blank, note }: { id: string; start?: Form; note?: string }) {
  const router = useRouter();
  const isNew = id === "new";
  const { data: list, mutate } = useApi<CompanyRow[]>("/api/companies", { refreshInterval: 3000 });
  const { data: connectors } = useApi<ConnectorRow[]>("/api/connectors", { refreshInterval: 5000 });
  const saved = list?.find((c) => c.id === id);
  const [f, setF] = useState<Form | null>(isNew ? start : null), [dirty, setDirty] = useState(false), [deleting, setDeleting] = useState(false);
  const [error, setError] = useState(""), [done, setDone] = useState(false), [busy, setBusy] = useState(false);
  // Until somebody types, the form follows what the first reading of Tally fills in.
  useEffect(() => { if (saved && !dirty) setF(toForm(saved)); }, [saved, dirty]);
  type Row = { guid: string; name: string };
  const key = saved?.mastersSyncedAt ? encodeURIComponent(saved.mastersSyncedAt) : null;
  const url = (kind: string, filter = "") => (key ? `/api/companies/${id}/masters?kind=${kind}&filter=${filter}&v=${key}` : null);
  const types = useApi<{ rows: Row[] }>(url("voucher_type", "sales_voucher")).data?.rows ?? [];
  const ledgers = useApi<{ rows: Row[] }>(url("ledger", "sales")).data?.rows ?? [];
  const godowns = useApi<{ rows: Row[] }>(url("godown")).data?.rows ?? [];
  const { data: roundOff } = useApi<{ rows: Row[] }>(url("ledger", "other") && `${url("ledger", "other")}&q=round`);
  const [roundName, setRoundName] = useState<string>();
  if (!isNew && list && !saved) return <Notice tone="bad">This company doesn't exist.</Notice>;
  if (!f) return <Loading />;
  const set = (p: Partial<Form>) => { setDone(false); setDirty(true); setF({ ...f, ...p }); };
  const opt = (p: Partial<CompanySettings>) => set({ settings: { ...f.settings, ...p } });
  const connector = connectors?.find((c) => c.id === f.connectorId);
  const books = [...new Set([...(connector?.known.map((c) => c.name) ?? []), ...(f.tallyName ? [f.tallyName] : [])])];
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try {
      if (isNew) { const r = await api<{ id: string }>("/api/companies", { json: f }); await mutate(); router.replace(`/companies/${r.id}`); }
      else { await api(`/api/companies/${id}`, { method: "PATCH", json: f }); await mutate(); setDirty(false); setDone(true); }
    } catch (x) { setError((x as Error).message); }
    setBusy(false);
  };
  const pick = (label: string, k: "voucherTypeGuid" | "salesInterGuid" | "salesIntraGuid" | "godownGuid", rows: Row[], none: string, hint?: string) =>
    <Field label={label} {...(hint ? { hint } : {})}>{(i) => <select id={i} className="input" value={f.settings[k] ?? ""} onChange={(e) => opt({ [k]: e.target.value || null })}><option value="">{none}</option>{rows.map((r) => <option key={r.guid} value={r.guid}>{r.name}</option>)}</select>}</Field>;
  return <form onSubmit={submit} className="mx-auto max-w-3xl"><PageTitle>{isNew ? "Add company" : f.name}</PageTitle>
    <div className="grid gap-5">
      {note && <Notice tone="info">{note}</Notice>}
      <section className="card grid gap-4 p-5 sm:grid-cols-2">
        <Field label="Company name" hint="As printed at the top of its proforma invoices" className="sm:col-span-2">{(i) => <input id={i} className="input" required value={f.name} onChange={(e) => set({ name: e.target.value })} />}</Field>
        <Field label="GSTIN" hint="Used to recognise this company's invoices">{(i) => <input id={i} className="input" maxLength={15} value={f.gstin} onChange={(e) => { const g = e.target.value.toUpperCase().trim(); set({ gstin: g, ...(STATES[g.slice(0, 2)] ? { stateCode: g.slice(0, 2) } : {}) }); }} />}</Field>
        <Field label="State">{(i) => <select id={i} className="input" required value={f.stateCode} onChange={(e) => set({ stateCode: e.target.value })}><option value="">Choose</option>{Object.entries(STATES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select>}</Field>
      </section>
      <section className="card grid gap-4 p-5 sm:grid-cols-2"><h2 className="font-semibold sm:col-span-2">Link to Tally</h2>
        <Field label="Connector">{(i) => <select id={i} className="input" value={f.connectorId ?? ""} onChange={(e) => set({ connectorId: e.target.value || null, tallyName: null })}><option value="">None</option>{connectors?.map((c) => <option key={c.id} value={c.id}>{c.name}{c.online ? "" : " (offline)"}</option>)}</select>}</Field>
        <Field label="Company in Tally" hint={f.connectorId ? "Not listed? Open it in Tally first." : "Choose a connector first."}>{(i) => <select id={i} className="input" disabled={!f.connectorId} value={f.tallyName ?? ""} onChange={(e) => set({ tallyName: e.target.value || null })}><option value="">Choose</option>{books.map((b) => <option key={b}>{b}</option>)}</select>}</Field>
      </section>
      {!isNew && <section className="card grid gap-4 p-5 sm:grid-cols-2"><h2 className="font-semibold sm:col-span-2">Posting</h2>
        {saved?.mastersSyncedAt && <p className="text-sm text-mute sm:col-span-2">Filled in from Tally where there was only one sensible choice. Check them once.</p>}
        {!saved?.mastersSyncedAt ? <p className="text-mute sm:col-span-2">{saved?.tallyName ? "Reading ledgers and items from Tally. This can take a few minutes for a large company." : "Link this company to Tally and save. Its voucher types and ledgers appear here."}</p> : <>
          {pick("Voucher type", "voucherTypeGuid", types, "Choose", "A Sales or Sales Order type")}
          {pick("Godown", "godownGuid", godowns, "Tally's default")}
          {pick("Sales ledger, other states", "salesInterGuid", ledgers, "Ask on the invoice")}
          {pick("Sales ledger, same state", "salesIntraGuid", ledgers, "Ask on the invoice")}
          <div><p className="mb-1 text-sm font-semibold">Round off ledger</p><Picker companyId={id} kind="ledger" filter="other" label="Round off ledger" clearable placeholder="Ask on the invoice" value={f.settings.roundOffGuid} name={roundName ?? roundOff?.rows.find((r) => r.guid === f.settings.roundOffGuid)?.name ?? (f.settings.roundOffGuid ? "Chosen" : undefined)} suggestions={(roundOff?.rows ?? []).map((r) => ({ ...r, score: 1 }))} onPick={(g) => { setRoundName(roundOff?.rows.find((r) => r.guid === g)?.name); opt({ roundOffGuid: g }); }} /></div>
          <Field label="Group for new customers">{(i) => <input id={i} className="input" required value={f.settings.partyGroup} onChange={(e) => opt({ partyGroup: e.target.value })} />}</Field>
          <label className="flex gap-3 sm:col-span-2"><input type="checkbox" className="mt-1 size-4" checked={f.settings.optionalVoucher} onChange={(e) => opt({ optionalVoucher: e.target.checked })} /><span><span className="font-semibold">Save as optional vouchers</span><span className="block text-sm text-mute">They don't affect accounts, stock or GST until someone regularises them in Tally.</span></span></label>
          <label className="flex gap-3 sm:col-span-2"><input type="checkbox" className="mt-1 size-4" checked={f.settings.usePiAsVoucherNumber} onChange={(e) => opt({ usePiAsVoucherNumber: e.target.checked })} /><span><span className="font-semibold">Use the PI number as the voucher number</span><span className="block text-sm text-mute">Only for voucher types with manual numbering. Otherwise Tally gives the next number.</span></span></label>
        </>}</section>}
      {error && <Notice tone="bad">{error}</Notice>}{done && <Notice tone="good">Saved</Notice>}
      {deleting && saved && <DeleteCompany company={saved} onClose={() => setDeleting(false)} onDone={() => router.push("/companies")} />}
      <div className="flex justify-end gap-2">{saved && <Button look="danger" className="mr-auto" onClick={() => setDeleting(true)}>Delete company</Button>}<Button onClick={() => router.push("/companies")}>Back</Button><Button type="submit" look="primary" disabled={busy}>Save</Button></div>
    </div></form>;
}
