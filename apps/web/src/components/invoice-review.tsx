"use client";
import { api, ApiError, useApi } from "@/lib/client";
import type { CompanyRow } from "@/lib/companies";
import type { InvoiceDetail } from "@/lib/invoices";
import { dec, formatINR, formatQty, isDecimal, lineAmount, parseAmount, recalculate, STATES, taxKey, type InvoiceData, type Mapping, type TaxKind } from "@tally-bridge/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { CreateMaster, type CreateTarget } from "./create-master";
import { DeleteInvoice } from "./delete-invoice";
import { History } from "./history";
import { PdfView } from "./pdf-view";
import { Picker } from "./picker";
import { Button, day, Dialog, Field, Loading, Notice, StatusBadge, when } from "./ui";

/** Keeps what is being typed to itself and hands it over when it is finished. */
function Cell({ value, onCommit, number, label, disabled, id, type = "text", area, wrap, places, required, className = "" }: { value: string; onCommit: (v: string) => void; number?: boolean; label?: string; disabled: boolean; id?: string; type?: string; area?: boolean; /** Grows with its text; still one paragraph. */ wrap?: boolean; places?: number; required?: boolean; className?: string }) {
  const shown = number ? (dec(value).isZero() && !value ? "" : places ? formatINR(value, Math.max(places, dec(value).decimalPlaces())) : formatQty(value)) : value;
  const [draft, setDraft] = useState<string | null>(null);
  const parsed = draft === null ? null : number ? parseAmount(draft) : draft.trim();
  const bad = (number && draft !== null && parsed === null) || (required && !(draft ?? value).trim());
  const done = () => { if (draft === null) return; if (parsed !== null && parsed !== value) onCommit(parsed); if (parsed !== null) setDraft(null); };
  const props = { id, "aria-label": label, "aria-invalid": bad || undefined, disabled, value: draft ?? shown, className: `input ${number ? "text-right" : ""} ${bad ? "!border-bad" : ""} ${className}`, onBlur: done,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.target.value), ...(number ? { inputMode: "decimal" as const, onFocus: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => e.target.select() } : {}) };
  if (wrap) return <textarea rows={1} {...props} className={`${props.className} block resize-none [field-sizing:content]`} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } if (e.key === "Escape") setDraft(null); }} />;
  return area ? <textarea rows={2} {...props} /> : <input type={type} {...props} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setDraft(null); }} />;
}

export function InvoiceReview({ id, canEdit, admin, ai }: { id: string; canEdit: boolean; admin: boolean; ai: boolean }) {
  const router = useRouter();
  const { data: d, error, mutate } = useApi<InvoiceDetail>(`/api/invoices/${id}`, { refreshInterval: (x) => (x?.status === "posting" ? 1500 : 0) });
  const { data: companies } = useApi<CompanyRow[]>("/api/companies", { refreshInterval: 10_000 });
  const [busy, setBusy] = useState(""), [problem, setProblem] = useState<ApiError | null>(null);
  const [ask, setAsk] = useState<"guesses" | "duplicate" | "delete" | "reopen" | null>(null);
  const [create, setCreate] = useState<CreateTarget | null>(null);
  const [showPdf, setShowPdf] = useState(true);
  // Edits are saved one after another, each on top of the version the last one produced.
  const latest = useRef<InvoiceDetail | undefined>(undefined);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [saving, setSaving] = useState(0);
  useEffect(() => { if (!saving) latest.current = d; }, [d, saving]);

  if (error && !d) return <Notice tone="bad">{error.message}</Notice>;
  if (!d) return <Loading />;
  const inv = d.data;
  const open = ["needs_review", "ready", "failed"].includes(d.status);
  const locked = !canEdit || !open || !!busy;
  const row = companies?.find((c) => c.id === d.companyId);

  // Edits run later, one after another: read what was chosen first, because React has put the old value back in the field by then.
  type Patch = { data?: InvoiceData; mapping?: Mapping; companyId?: string };
  const save = (make: (now: InvoiceDetail) => Patch) => {
    setProblem(null); setSaving((n) => n + 1);
    const run = queue.current.then(async () => {
      const now = latest.current!;
      const patch = make(now);
      void mutate({ ...now, ...(patch.data ? { data: patch.data } : {}) }, { revalidate: false });
      try { latest.current = await api<InvoiceDetail>(`/api/invoices/${id}`, { method: "PATCH", json: { version: now.version, ...patch } }); void mutate(latest.current, { revalidate: false }); }
      catch (e) { setProblem(e as ApiError); latest.current = await mutate() ?? latest.current; throw e; }
    }).finally(() => setSaving((n) => n - 1));
    queue.current = run.catch(() => undefined);
  };
  const edit = (f: (x: InvoiceData) => InvoiceData, recalc = false) => save((now) => ({ data: recalc ? recalculate(f(now.data)) : f(now.data) }));
  const map = (f: (m: Mapping) => Mapping) => save((now) => ({ mapping: f(now.own) }));
  const act = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name); setProblem(null); setAsk(null);
    try { await queue.current; await fn(); } catch (e) { if ((e as ApiError).code === "DUPLICATE") setAsk("duplicate"); setProblem(e as ApiError); }
    latest.current = await mutate() ?? latest.current;
    setBusy("");
  };
  const post = (allowDuplicate = false) => { scrollTo({ top: 0 }); return act("post", () => api(`/api/invoices/${id}/post`, { json: { version: latest.current!.version, confirm: true, allowDuplicate } })); };

  const issues = (path: string) => d.issues.filter((i) => i.path === path);
  const Issues = ({ path }: { path: string }) => <>{issues(path).map((i, n) => <p key={n} className={`mt-1 text-sm ${i.severity === "error" ? "text-bad" : "text-warn"}`}>{i.message}</p>)}</>;
  const errors = d.issues.filter((i) => i.severity === "error"), warnings = d.issues.filter((i) => i.severity === "warning");
  const guesses = Object.entries(d.origins).filter(([, o]) => o === "guess").map(([p]) => p);
  const wrong = d.issues.some((i) => ["LINE_AMOUNT", "TAXABLE_MISMATCH", "TAX_AMOUNT", "TOTAL_MISMATCH"].includes(i.code));
  const name = (g: string | null | undefined) => (g ? d.names[g]?.name : undefined);
  const companyId = d.companyId;
  const pickerFor = (path: string, value: string | null | undefined, label: string) => ({ companyId: companyId!, label, value: value ?? null, name: name(value), origin: d.origins[path], suggestions: d.suggestions[path], disabled: locked });
  const taxMode = inv.taxes.some((t) => t.kind === "IGST") ? "inter" : inv.taxes.some((t) => t.kind === "CGST") ? "intra" : "none";
  const simpleTax = new Set(inv.taxes.map((t) => t.kind)).size === inv.taxes.length && !inv.taxes.some((t) => t.kind === "CESS");
  const gst = inv.taxes.reduce((a, t) => a.plus(dec(t.rate)), dec(0));
  const setTax = (mode: string, rate: string) => edit((x) => ({ ...x, taxes: mode === "none" ? [] : mode === "inter" ? [{ kind: "IGST" as TaxKind, rate, amount: "0" }] : (["CGST", "SGST"] as TaxKind[]).map((kind) => ({ kind, rate: dec(rate).div(2).toFixed(), amount: "0" })) }), true);
  const guessLabel = (p: string): [string, string | undefined] => {
    const [k, n] = p.split("."), i = Number(n);
    if (k === "lines") return [inv.lines[i]?.description ?? "", name(d.mapping.lines[inv.lines[i]?.id ?? ""])];
    if (k === "charges") return [inv.charges[i]?.description ?? "", name(d.mapping.charges[inv.charges[i]?.id ?? ""])];
    if (k === "taxes") { const t = inv.taxes[i]!; return [`${t.kind} ${t.rate}%`, name(d.mapping.taxes[taxKey(t)])]; }
    return k === "party" ? ["Customer", name(d.mapping.party)] : k === "sales" ? ["Sales ledger", name(d.mapping.sales)] : ["Round off", name(d.mapping.roundOff)];
  };

  return <>
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <Link href="/" className="font-medium text-navy hover:underline">Invoices</Link><span aria-hidden className="text-mute">/</span>
      <h1 className="text-xl font-semibold [overflow-wrap:anywhere]">{inv.piNumber || d.fileName}</h1><StatusBadge status={d.status} />
      <span className="text-sm text-mute" role="status">{saving ? "Saving" : ""}</span>
      <div className="ml-auto flex flex-wrap gap-2">
        <Button small look="quiet" onClick={() => setShowPdf(!showPdf)} aria-pressed={showPdf}>{showPdf ? "Hide PDF" : "Show PDF"}</Button>
        {canEdit && open && ai && <Button small look="quiet" disabled={!!busy} onClick={() => act("reread", () => api(`/api/invoices/${id}/reread`, { json: { version: latest.current!.version } }))}>{busy === "reread" ? "Reading" : "Read again with AI"}</Button>}
        {(d.status === "posted" ? admin : canEdit && d.status !== "posting") && <Button small look="danger" disabled={!!busy} onClick={() => setAsk("delete")}>Delete</Button>}
      </div>
    </div>

    <div className="mb-4 grid gap-3">
      {d.status === "posted" && d.tally && <Notice tone="good" action={canEdit && <Button small onClick={() => setAsk("reopen")}>Reopen</Button>}>
        <strong>In Tally{d.tally.voucherNumber && ` as voucher ${d.tally.voucherNumber}`}</strong>, dated {day(d.tally.date)}. Sent {when(d.postedAt as unknown as string)}.{d.tally.optional && " Saved as an optional voucher."}
      </Notice>}
      {d.status === "posted" && d.tally?.warnings.map((w) => <Notice key={w} tone="warn">{w}</Notice>)}
      {d.status === "posting" && <Notice tone="info" action={canEdit && d.job?.status === "queued" && <Button small onClick={() => act("cancel", () => api(`/api/invoices/${id}/cancel`, { method: "POST" }))}>Cancel</Button>}>
        {d.job?.status === "queued" && !d.job.connectorOnline ? "Waiting for the Tally computer to come online. It will be sent then, within 24 hours." : "Sending to Tally."}</Notice>}
      {d.status === "failed" && d.postError && <Notice tone="bad" action={d.postError.code === "DUPLICATE" && canEdit && <Button small look="danger" onClick={() => setAsk("duplicate")}>Post anyway</Button>}>{d.postError.message}</Notice>}
      {problem && !(ask === "duplicate") && <Notice tone="bad" action={typeof problem.body.otherId === "string" && <Link className="font-semibold underline" href={`/invoices/${problem.body.otherId}`}>Open the other one</Link>}>{problem.message}</Notice>}
      {open && d.readNote && <Notice tone="warn">{d.readNote}</Notice>}
      {open && d.source === "ai" && !d.reviewed && <Notice tone="warn">Read by AI. Compare the figures with the PDF before posting.</Notice>}
      {open && d.twins.length > 0 && <Notice tone="warn" action={<Link className="font-semibold underline" href={`/invoices/${d.twins[0]!.id}`}>Open the other one</Link>}>Another upload has the same PI number.</Notice>}
    </div>

    <div className={`grid grid-cols-1 items-start gap-5 ${showPdf ? "xl:grid-cols-[minmax(0,1fr)_minmax(360px,36%)]" : ""}`}>
      <div className="grid min-w-0 grid-cols-1 gap-5">
        <section className="card grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Invoice details">
          <Field label="Our company">{(f) => <><select id={f} className="input" disabled={locked} value={companyId ?? ""} onChange={(e) => { const companyId = e.target.value; save(() => ({ companyId })); }}><option value="" disabled>Choose</option>{companies?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><Issues path="company" /></>}</Field>
          <Field label="PI number">{(f) => <><Cell id={f} disabled={locked} value={inv.piNumber} onCommit={(v) => edit((x) => ({ ...x, piNumber: v }))} /><Issues path="piNumber" /></>}</Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="PI date">{(f) => <><Cell id={f} type="date" disabled={locked} value={inv.date} onCommit={(v) => edit((x) => ({ ...x, date: v }))} /><Issues path="date" /></>}</Field>
            <Field label="Voucher date">{(f) => <><Cell id={f} type="date" disabled={locked} value={d.mapping.voucherDate ?? inv.date} onCommit={(v) => map((m) => ({ ...m, voucherDate: v || null }))} /><Issues path="voucherDate" /></>}</Field>
          </div>
          <Field label="Buyer on the invoice">{(f) => <><Cell id={f} disabled={locked} value={inv.buyer.name} onCommit={(v) => edit((x) => ({ ...x, buyer: { ...x.buyer, name: v } }))} /><Issues path="buyer.name" /></>}</Field>
          <Field label="Buyer GSTIN">{(f) => <><Cell id={f} disabled={locked} value={inv.buyer.gstin} onCommit={(v) => edit((x) => ({ ...x, buyer: { ...x.buyer, gstin: v.toUpperCase().replace(/\s/g, "") } }))} /><Issues path="buyer.gstin" /></>}</Field>
          <Field label="Place of supply">{(f) => <><select id={f} className="input" disabled={locked} value={inv.placeOfSupply} onChange={(e) => { const placeOfSupply = e.target.value; edit((x) => ({ ...x, placeOfSupply })); }}><option value="">Choose</option>{Object.entries(STATES).map(([c, n]) => <option key={c} value={c}>{n} ({c})</option>)}</select><Issues path="placeOfSupply" /></>}</Field>
          <Field label="Buyer address">{(f) => <Cell id={f} area disabled={locked} value={inv.buyer.address} onCommit={(v) => edit((x) => ({ ...x, buyer: { ...x.buyer, address: v } }))} />}</Field>
          <Field label="Narration" className="sm:col-span-1 lg:col-span-2">{(f) => <Cell id={f} area disabled={locked} value={inv.notes} onCommit={(v) => edit((x) => ({ ...x, notes: v }))} />}</Field>
          {companyId && <>
            <div className="sm:col-span-1"><p className="mb-1 text-sm font-semibold text-navy">Customer in Tally</p><Picker {...pickerFor("party", d.mapping.party, "Customer in Tally")} kind="ledger" filter="party" onPick={(g) => map((m) => ({ ...m, party: g }))} onCreate={() => setCreate({ type: "party" })} /><Issues path="party" /></div>
            <div><p className="mb-1 text-sm font-semibold text-navy">Sales ledger</p><Picker {...pickerFor("sales", d.mapping.sales, "Sales ledger")} kind="ledger" filter="sales" onPick={(g) => map((m) => ({ ...m, sales: g }))} /><Issues path="sales" /></div>
          </>}
        </section>

        <section className="card" aria-label="Goods">
          <div className="relative overflow-x-auto"><table className="w-full min-w-[780px] [&_td]:!px-1.5 [&_th]:!px-3 [&_td:first-child]:!pl-3 [&_td:last-child]:!pr-3"><thead><tr><th className="th w-10">Sr</th><th className="th">Description and Tally item</th><th className="th w-24">HSN</th><th className="th w-28 !text-right">Qty</th><th className="th w-20">Unit</th><th className="th w-28 !text-right">Rate</th><th className="th w-32 !text-right">Amount</th>{!locked && <th className="th w-10"><span className="sr-only">Remove</span></th>}</tr></thead>
            <tbody>
              {inv.lines.map((l, i) => { const set = (p: Partial<typeof l>, money = false) => edit((x) => ({ ...x, lines: x.lines.map((y) => { if (y.id !== l.id) return y; const n = { ...y, ...p }; return money ? { ...n, amount: lineAmount(n) } : n; }) }), money);
                return <tr key={l.id}><td className="td text-mute">{i + 1}</td>
                  <td className="td"><div className="grid gap-1.5"><Cell wrap label={`Line ${i + 1} description`} disabled={locked} value={l.description} required onCommit={(v) => set({ description: v })} />
                    {companyId && <Picker {...pickerFor(`lines.${i}`, d.mapping.lines[l.id], `Tally item for line ${i + 1}`)} placeholder="Choose the Tally item" kind="stock_item" onPick={(g) => map((m) => ({ ...m, lines: { ...m.lines, [l.id]: g } }))} onCreate={() => setCreate({ type: "item", index: i })} />}</div><Issues path={`lines.${i}`} /></td>
                  <td className="td"><Cell label={`Line ${i + 1} HSN`} disabled={locked} value={l.hsn} onCommit={(v) => set({ hsn: v })} /></td>
                  <td className="td"><Cell number label={`Line ${i + 1} quantity`} disabled={locked} value={l.qty} onCommit={(v) => set({ qty: v }, true)} /></td>
                  <td className="td"><Cell label={`Line ${i + 1} unit`} disabled={locked} value={l.unit} onCommit={(v) => set({ unit: v })} /></td>
                  <td className="td"><Cell number places={2} label={`Line ${i + 1} rate`} disabled={locked} value={l.rate} onCommit={(v) => set({ rate: v }, true)} /></td>
                  <td className="td pt-4 text-right">{formatINR(l.amount)}</td>
                  {!locked && <td className="td"><button type="button" aria-label={`Remove line ${i + 1}`} className="rounded px-1.5 py-1 text-mute hover:bg-bad-bg hover:text-bad" onClick={() => edit((x) => ({ ...x, lines: x.lines.filter((y) => y.id !== l.id) }), true)}>✕</button></td>}</tr>; })}
              {inv.charges.map((c, i) => <tr key={c.id}><td className="td" />
                <td className="td" colSpan={5}><div className="grid gap-1.5 lg:grid-cols-2"><Cell wrap label={`Charge ${i + 1} description`} disabled={locked} value={c.description} onCommit={(v) => edit((x) => ({ ...x, charges: x.charges.map((y) => (y.id === c.id ? { ...y, description: v } : y)) }))} />
                  {companyId && <Picker {...pickerFor(`charges.${i}`, d.mapping.charges[c.id], `Ledger for ${c.description}`)} placeholder="Choose the ledger" kind="ledger" filter="other" onPick={(g) => map((m) => ({ ...m, charges: { ...m.charges, [c.id]: g } }))} onCreate={() => setCreate({ type: "charge", index: i })} />}</div><Issues path={`charges.${i}`} /></td>
                <td className="td"><Cell number places={2} label={`Charge ${i + 1} amount`} disabled={locked} value={c.amount} onCommit={(v) => edit((x) => ({ ...x, charges: x.charges.map((y) => (y.id === c.id ? { ...y, amount: v } : y)) }), true)} /></td>
                {!locked && <td className="td"><button type="button" aria-label={`Remove ${c.description}`} className="rounded px-1.5 py-1 text-mute hover:bg-bad-bg hover:text-bad" onClick={() => edit((x) => ({ ...x, charges: x.charges.filter((y) => y.id !== c.id) }), true)}>✕</button></td>}</tr>)}
            </tbody></table></div>
          <Issues path="lines" />
          {!locked && <div className="flex gap-2 border-t border-line p-3"><Button small onClick={() => edit((x) => ({ ...x, lines: [...x.lines, { id: crypto.randomUUID(), description: "New item", hsn: "", qty: "1", unit: "Kg", rate: "0", amount: "0" }] }), true)}>Add line</Button><Button small onClick={() => edit((x) => ({ ...x, charges: [...x.charges, { id: crypto.randomUUID(), description: "New charge", amount: "0" }] }), true)}>Add charge</Button></div>}
        </section>

        <section className="card grid gap-5 p-4 lg:grid-cols-2" aria-label="Tax and totals">
          <div className="grid content-start gap-3">
            {simpleTax && <div className="grid grid-cols-2 gap-3"><Field label="GST">{(f) => <select id={f} className="input" disabled={locked} value={taxMode} onChange={(e) => setTax(e.target.value, gst.isZero() ? "18" : gst.toFixed())}><option value="inter">IGST</option><option value="intra">CGST and SGST</option><option value="none">None</option></select>}</Field>
              {taxMode !== "none" && <Field label="Total GST %">{(f) => <Cell id={f} number disabled={locked} value={gst.toFixed()} onCommit={(v) => isDecimal(v) && setTax(taxMode, v)} />}</Field>}</div>}
            {companyId && inv.taxes.map((t, i) => <div key={taxKey(t)}><p className="mb-1 text-sm font-semibold text-navy">{t.kind} {t.rate}% ledger</p><Picker {...pickerFor(`taxes.${i}`, d.mapping.taxes[taxKey(t)], `${t.kind} ledger`)} kind="ledger" filter="tax" onPick={(g) => map((m) => ({ ...m, taxes: { ...m.taxes, [taxKey(t)]: g } }))} /><Issues path={`taxes.${i}`} /></div>)}
            {companyId && !dec(inv.roundOff).isZero() && <div><p className="mb-1 text-sm font-semibold text-navy">Round off ledger</p><Picker {...pickerFor("roundOff", d.mapping.roundOff, "Round off ledger")} kind="ledger" filter="other" onPick={(g) => map((m) => ({ ...m, roundOff: g }))} /><Issues path="roundOff" /></div>}
          </div>
          <div><table className="w-full"><tbody>
            {([["Taxable value", inv.taxableValue], ...inv.taxes.map((t) => [`${t.kind} @ ${t.rate}%`, t.amount]), ["Round off", inv.roundOff]] as [string, string][]).map(([k, v]) => <tr key={k}><td className="py-1.5 text-mute">{k}</td><td className="py-1.5 text-right">{formatINR(v)}</td></tr>)}
            <tr className="border-t border-line text-lg font-semibold"><td className="py-2">Grand total</td><td className="py-2 text-right">{formatINR(inv.grandTotal)}</td></tr></tbody></table>
            <Issues path="taxableValue" /><Issues path="taxes" /><Issues path="grandTotal" />
            {!locked && wrong && <Button small className="mt-3" onClick={() => edit((x) => ({ ...x, lines: x.lines.map((l) => ({ ...l, amount: lineAmount(l) })) }), true)}>Recalculate from quantity and rate</Button>}
          </div>
        </section>
        <History id={id} version={d.version} />
      </div>
      {showPdf && <div className="card h-[70vh] overflow-hidden xl:sticky xl:top-4 xl:h-[calc(100dvh-8rem)]"><PdfView url={`/api/invoices/${id}/file`} /></div>}
    </div>

    {canEdit && open && <div className="sticky bottom-0 z-10 -mx-4 mt-5 border-t border-line bg-white px-4 py-3"><div className="flex flex-wrap items-center gap-x-5 gap-y-2">
      <div className="min-w-0 flex-1 basis-72">{errors.length ? <details><summary className="font-semibold text-bad">{errors.length === 1 ? "1 thing to fix" : `${errors.length} things to fix`} before posting</summary><ul className="mt-2 max-h-40 list-disc overflow-auto pl-5 text-sm">{errors.map((e, i) => <li key={i}>{e.message}</li>)}</ul></details>
        : <p className={guesses.length ? "text-warn" : "text-good"}>{guesses.length ? `${guesses.length === 1 ? "1 suggested pick" : `${guesses.length} suggested picks`} to check` : "Everything is matched"}{warnings.length ? `. ${warnings.length === 1 ? "1 note" : `${warnings.length} notes`} above` : ""}</p>}
        {row && !row.openInTally && <p className="text-sm text-mute">{row.connectorOnline ? `${row.tallyName ?? row.name} isn't open in Tally.` : "The Tally computer is offline. A posting will wait for it."}</p>}</div>
      <span className="text-lg font-semibold tabular-nums">₹ {formatINR(inv.grandTotal)}</span>
      <Button look="primary" disabled={!!busy || saving > 0 || errors.length > 0} onClick={() => (guesses.length ? setAsk("guesses") : post())}>{busy === "post" ? "Sending" : d.status === "failed" ? "Post again" : "Post to Tally"}</Button>
    </div></div>}

    {create && companyId && <CreateMaster target={create} inv={inv} companyId={companyId} partyGroup={row?.settings.partyGroup ?? "Sundry Debtors"} onClose={() => setCreate(null)} onDone={(g) => { const t = create; setCreate(null); map((m) => (t.type === "party" ? { ...m, party: g } : t.type === "item" ? { ...m, lines: { ...m.lines, [inv.lines[t.index]!.id]: g } } : { ...m, charges: { ...m.charges, [inv.charges[t.index]!.id]: g } })); }} />}
    {ask === "guesses" && <Dialog title="Check the suggested picks" onClose={() => setAsk(null)}><p className="mb-3 text-mute">These were matched by name. Posting confirms them, and they'll be remembered.</p>
      <ul className="mb-5 max-h-80 divide-y divide-line overflow-auto border-y border-line">{guesses.map((g) => { const [a, b] = guessLabel(g); return <li key={g} className="py-2"><span className="block text-sm text-mute">{a}</span><span className="font-semibold">{b}</span></li>; })}</ul>
      <div className="flex justify-end gap-2"><Button onClick={() => setAsk(null)}>Go back</Button><Button look="primary" onClick={() => post()}>Post to Tally</Button></div></Dialog>}
    {ask === "duplicate" && <Dialog title="Post a second voucher?" onClose={() => setAsk(null)}><p className="mb-5">{problem?.message ?? d.postError?.message} Posting now creates another voucher with the same PI number.</p><div className="flex justify-end gap-2"><Button onClick={() => setAsk(null)}>Don't post</Button><Button look="danger" onClick={() => post(true)}>Post second voucher</Button></div></Dialog>}
    {ask === "delete" && <DeleteInvoice invoice={{ id, status: d.status, piNumber: inv.piNumber, fileName: d.fileName }} onClose={() => setAsk(null)} onDone={() => router.push("/")} />}
    {ask === "reopen" && <Dialog title="Reopen this invoice?" onClose={() => setAsk(null)}><p className="mb-5">Do this after deleting or cancelling the voucher in Tally. Reopening doesn't change anything in Tally.</p><div className="flex justify-end gap-2"><Button onClick={() => setAsk(null)}>Cancel</Button><Button look="primary" onClick={() => act("reopen", () => api(`/api/invoices/${id}/reopen`, { method: "POST" }))}>Reopen</Button></div></Dialog>}
  </>;
}
