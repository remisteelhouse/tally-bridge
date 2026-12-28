"use client";
import type { InvoiceList } from "@/app/api/invoices/route";
import { api, ApiError, useApi } from "@/lib/client";
import type { CompanyRow } from "@/lib/companies";
import { formatINR } from "@tally-bridge/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useDeferredValue, useRef, useState } from "react";
import { DeleteInvoice } from "./delete-invoice";
import { Button, day, Loading, Notice, PageTitle, StatusBadge } from "./ui";

type Upload = { name: string; state: "waiting" | "reading" | "done" | "same" | "error"; message?: string; id?: string };
const TABS: [string, string, string | null][] = [["all", "All", null], ["open", "Needs review", "needs_review"], ["ready", "Ready", "ready"], ["posting", "Sending", "posting"], ["failed", "Failed", "failed"], ["posted", "In Tally", "posted"], ["discarded", "Discarded", "discarded"]];

export function InvoiceListView({ canEdit, admin }: { canEdit: boolean; admin: boolean }) {
  const router = useRouter();
  const [tab, setTab] = useState("all"), [company, setCompany] = useState(""), [q, setQ] = useState(""), [page, setPage] = useState(1);
  const query = useDeferredValue(q);
  const { data, error, mutate } = useApi<InvoiceList>(`/api/invoices?${new URLSearchParams({ status: tab, q: query, page: String(page), ...(company ? { company } : {}) })}`, { keepPreviousData: true, refreshInterval: (d) => (d?.counts.posting ? 2000 : 15_000) });
  const { data: companies } = useApi<CompanyRow[]>("/api/companies");
  const [uploads, setUploads] = useState<Upload[]>([]), [over, setOver] = useState(false), [problem, setProblem] = useState("");
  const [sending, setSending] = useState<Set<string>>(new Set());
  const [doomed, setDoomed] = useState<InvoiceList["rows"][number] | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const upload = async (files: File[]) => {
    if (!files.length) return;
    const list: Upload[] = files.map((f) => ({ name: f.name, state: "waiting" }));
    setUploads(list);
    const set = (i: number, u: Partial<Upload>) => { list[i] = { ...list[i]!, ...u }; setUploads([...list]); };
    for (let i = 0; i < files.length; i++) {
      set(i, { state: "reading" });
      const form = new FormData(); form.set("file", files[i]!);
      try { const r = await api<{ id: string; existing: boolean }>("/api/invoices", { form }); set(i, { state: r.existing ? "same" : "done", id: r.id }); }
      catch (e) { set(i, { state: "error", message: (e as Error).message }); }
      void mutate();
    }
    if (list.length === 1 && list[0]!.id) router.push(`/invoices/${list[0]!.id}`);
    else setUploads(list.filter((u) => u.state !== "done"));
  };
  const post = async (r: InvoiceList["rows"][number]) => {
    setSending((s) => new Set(s).add(r.id)); setProblem("");
    try { await api(`/api/invoices/${r.id}/post`, { json: { version: r.version } }); }
    catch (e) { setProblem(`${r.piNumber || r.fileName}: ${(e as ApiError).message}`); }
    await mutate();
    setSending((s) => { const n = new Set(s); n.delete(r.id); return n; });
  };

  return <>
    <PageTitle>Invoices</PageTitle>
    {companies && !companies.length && <div className="mb-4"><Notice tone="info" action={<Link className="font-semibold underline" href="/connectors">Set up</Link>}>Before the first invoice, connect the Tally computer and add your companies.</Notice></div>}
    {canEdit && <div onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void upload([...e.dataTransfer.files]); }}
      className={`mb-5 flex flex-wrap items-center justify-center gap-3 rounded-md border-2 border-dashed px-4 py-6 ${over ? "border-navy bg-wash" : "border-field bg-white"}`}>
      <Button look="primary" onClick={() => input.current?.click()}>Upload proforma PDFs</Button><span className="text-mute">or drop them here</span>
      <input ref={input} type="file" accept="application/pdf,.pdf" multiple className="sr-only" tabIndex={-1} aria-label="Proforma PDFs" onChange={(e) => { void upload([...(e.target.files ?? [])]); e.target.value = ""; }} />
    </div>}
    {uploads.length > 0 && <ul className="card mb-5 divide-y divide-line" aria-live="polite">{uploads.map((u, i) => <li key={i} className="flex flex-wrap justify-between gap-2 px-4 py-2"><span className="[overflow-wrap:anywhere]">{u.name}</span>
      <span className={u.state === "error" ? "text-bad" : "text-mute"}>{u.state === "error" ? u.message : u.state === "same" ? <Link className="font-semibold text-navy underline" href={`/invoices/${u.id}`}>Already uploaded. Open it</Link> : u.state === "reading" ? "Reading" : u.state === "done" ? "Read" : "Waiting"}</span></li>)}</ul>}
    {problem && <div className="mb-4"><Notice tone="bad">{problem}</Notice></div>}
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-1">{TABS.map(([k, label, s]) => { const n = s ? data?.counts[s] : undefined; if (["posting", "failed", "discarded"].includes(k) && !n && tab !== k) return null;
        return <button key={k} type="button" aria-pressed={tab === k} onClick={() => { setTab(k); setPage(1); }} className={`rounded px-3 py-1.5 font-medium ${tab === k ? "bg-navy text-white" : "text-mute hover:bg-wash hover:text-ink"}`}>{label}{n ? ` ${n}` : ""}</button>; })}</div>
      <div className="flex flex-1 flex-wrap justify-end gap-2">
        <select aria-label="Company" className="input !w-auto" value={company} onChange={(e) => { setCompany(e.target.value); setPage(1); }}><option value="">All companies</option>{companies?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <input type="search" aria-label="Search" placeholder="PI number or buyer" className="input !w-56" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
      </div>
    </div>
    {error && <Notice tone="bad">{error.message}</Notice>}
    {!data ? !error && <Loading /> : !data.rows.length ? <p className="card px-4 py-10 text-center text-mute">{q || company || tab !== "all" ? "No invoices match." : "No invoices yet."}</p> :
      <div className="card overflow-x-auto"><table className="w-full min-w-[820px]"><thead><tr><th className="th">PI number</th><th className="th">Buyer</th><th className="th">Company</th><th className="th">Date</th><th className="th !text-right">Total</th><th className="th">Status</th><th className="th"><span className="sr-only">Action</span></th></tr></thead>
        <tbody>{data.rows.map((r) => <tr key={r.id} className="hover:bg-page">
          <td className="td"><Link href={`/invoices/${r.id}`} className="font-semibold text-navy underline-offset-2 hover:underline">{r.piNumber || r.fileName}</Link></td>
          <td className="td">{r.buyerName || <span className="text-mute">Unknown</span>}</td><td className="td">{r.companyName ?? <span className="text-warn">Not chosen</span>}</td><td className="td whitespace-nowrap">{day(r.invoiceDate)}</td>
          <td className="td text-right whitespace-nowrap">{formatINR(r.grandTotal)}</td>
          <td className="td max-w-72"><StatusBadge status={r.status} />{r.status === "posted" && r.tally?.voucherNumber && <span className="ml-2 text-sm text-mute">No. {r.tally.voucherNumber}</span>}{r.status === "failed" && <p className="mt-1 line-clamp-2 text-sm text-bad">{r.postError?.message}</p>}</td>
          <td className="td text-right"><div className="flex items-center justify-end gap-3">{r.status === "ready" && canEdit ? <Button small look="primary" disabled={sending.has(r.id)} onClick={() => post(r)}>Post to Tally</Button> : <Link href={`/invoices/${r.id}`} className="font-semibold text-navy hover:underline">{r.status === "needs_review" ? "Review" : "Open"}</Link>}
            {(r.status === "posted" ? admin : canEdit && r.status !== "posting") && <Button small look="danger" aria-label={`Delete ${r.piNumber || r.fileName}`} onClick={() => setDoomed(r)}>Delete</Button>}</div></td>
        </tr>)}</tbody></table></div>}
    {doomed && <DeleteInvoice invoice={doomed} onClose={() => setDoomed(null)} onDone={() => { setDoomed(null); void mutate(); }} />}
    {data && (page > 1 || data.more) && <div className="mt-3 flex items-center justify-end gap-2"><Button small disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button><span className="text-mute">Page {page}</span><Button small disabled={!data.more} onClick={() => setPage(page + 1)}>Next</Button></div>}
  </>;
}
