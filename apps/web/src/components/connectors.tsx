"use client";
import type { ConnectorRow } from "@/app/api/connectors/route";
import { api, useApi } from "@/lib/client";
import { useState } from "react";
import { Button, Confirm, Dialog, Field, Loading, Notice, Online, PageTitle } from "./ui";
export function Connectors({ admin }: { admin: boolean }) {
  const { data, mutate } = useApi<ConnectorRow[]>("/api/connectors", { refreshInterval: 3000 });
  const [adding, setAdding] = useState(false), [token, setToken] = useState(""), [copied, setCopied] = useState(false), [error, setError] = useState("");
  const [ask, setAsk] = useState<{ c: ConnectorRow } | null>(null);
  const [doomed, setDoomed] = useState<ConnectorRow | null>(null);
  const run = async (fn: () => Promise<{ token?: string } | unknown>) => { setError(""); try { const r = (await fn()) as { token?: string }; if (r.token) { setToken(r.token); setCopied(false); } setAdding(false); } catch (e) { setError((e as Error).message); } setAsk(null); void mutate(); };
  return <><PageTitle action={admin && <Button look="primary" onClick={() => setAdding(true)}>Add connector</Button>}>Connectors</PageTitle>
    <p className="mb-4 max-w-prose text-mute">A connector is the TallyBridge app on the computer where Tally runs. One connector serves every company open in that Tally.</p>
    {error && <div className="mb-4"><Notice tone="bad">{error}</Notice></div>}
    {!data ? <Loading /> : !data.length ? <p className="card px-4 py-10 text-center text-mute">No connectors yet.</p> : <ul className="grid gap-3">{data.map((c) => <li key={c.id} className="card flex flex-wrap items-center gap-x-8 gap-y-3 p-4">
      <div className="flex-1 basis-48"><p className="text-lg font-semibold">{c.name}</p><p className="text-sm text-mute">{c.hostname ? `${c.hostname}, version ${c.version}` : "Never connected"}</p></div>
      <div className="basis-80"><Online on={c.online}>{c.online ? "Computer online" : "Computer offline"}</Online>{c.status && <p className={`text-sm ${c.status.tallyReachable ? "text-mute" : "text-bad"}`}>{c.status.tallyReachable ? `Open in Tally: ${c.status.companies.map((x) => x.name).join(", ") || "no company"}` : c.status.error}</p>}</div>
      {admin && <div className="flex gap-2"><Button small onClick={() => setAsk({ c })}>New token</Button><Button small look="danger" onClick={() => setDoomed(c)}>Delete</Button></div>}</li>)}</ul>}
    {adding && <Dialog title="Add connector" onClose={() => setAdding(false)}><form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void run(() => api("/api/connectors", { json: Object.fromEntries(new FormData(e.currentTarget)) })); }}>
      <Field label="Name" hint="For example, Accounts office PC">{(i) => <input id={i} name="name" className="input" required maxLength={100} />}</Field><div className="flex justify-end gap-2"><Button onClick={() => setAdding(false)}>Cancel</Button><Button look="primary" type="submit">Add</Button></div></form></Dialog>}
    {token && <Dialog title="Connector token" onClose={() => setToken("")}><p className="mb-3">Open TallyBridge on the Tally computer, go to Settings and paste this. It is shown only once.</p>
      <code className="mb-4 block rounded border border-line bg-page p-3 break-all select-all">{token}</code><div className="flex justify-end gap-2"><Button onClick={() => navigator.clipboard.writeText(token).then(() => setCopied(true), () => undefined)}>{copied ? "Copied" : "Copy"}</Button><Button look="primary" onClick={() => setToken("")}>Done</Button></div></Dialog>}
    {ask && <Dialog title={`Replace the token for ${ask.c.name}?`} onClose={() => setAsk(null)}><p className="mb-5">The current token stops working the next time that computer connects.</p>
      <div className="flex justify-end gap-2"><Button onClick={() => setAsk(null)}>Cancel</Button><Button look="danger" onClick={() => run(() => api(`/api/connectors/${ask.c.id}`, { method: "POST" }))}>Replace token</Button></div></Dialog>}
    {doomed && <Confirm title={`Delete ${doomed.name}?`} action="Delete connector" onClose={() => setDoomed(null)} onConfirm={async () => { await api(`/api/connectors/${doomed.id}`, { method: "DELETE" }); setDoomed(null); void mutate(); }}>
      <p>That computer can no longer connect. Your companies and invoices stay, and the companies link themselves again when a new connector finds them open in Tally.</p></Confirm>}</>;
}
