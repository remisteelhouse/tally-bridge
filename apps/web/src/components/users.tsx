"use client";
import type { Role } from "@/db/schema";
import { api, useApi } from "@/lib/client";
import { useState } from "react";
import { Button, Dialog, Field, Loading, Notice, PageTitle } from "./ui";
type U = { id: string; email: string; name: string; role: Role; disabled: boolean };
const ROLES: [Role, string][] = [["admin", "Administrator: everything"], ["operator", "Operator: uploads and posts invoices"], ["viewer", "Viewer: only looks"]];
export function Users({ me }: { me: string }) {
  const { data, mutate } = useApi<U[]>("/api/users");
  const [error, setError] = useState(""), [form, setForm] = useState<"add" | U | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setError(""); try { await fn(); setForm(null); } catch (e) { setError((e as Error).message); } void mutate(); };
  return <><PageTitle action={<Button look="primary" onClick={() => { setError(""); setForm("add"); }}>Add user</Button>}>Users</PageTitle>
    {error && !form && <div className="mb-4"><Notice tone="bad">{error}</Notice></div>}
    {!data ? <Loading /> : <div className="card overflow-x-auto"><table className="w-full min-w-[640px]"><thead><tr><th className="th">Name</th><th className="th">Email</th><th className="th">Role</th><th className="th"><span className="sr-only">Actions</span></th></tr></thead><tbody>{data.map((u) => <tr key={u.id}>
      <td className="td">{u.name}{u.disabled && <span className="ml-2 text-sm text-bad">Blocked</span>}</td><td className="td">{u.email}</td>
      <td className="td"><select aria-label={`Role of ${u.name}`} className="input !w-auto" disabled={u.id === me} value={u.role} onChange={(e) => run(() => api(`/api/users/${u.id}`, { method: "PATCH", json: { role: e.target.value } }))}>{ROLES.map(([r, t]) => <option key={r} value={r}>{t.split(":")[0]}</option>)}</select></td>
      <td className="td text-right">{u.id !== me && <span className="inline-flex gap-2"><Button small onClick={() => { setError(""); setForm(u); }}>Reset password</Button><Button small look={u.disabled ? "plain" : "danger"} onClick={() => run(() => api(`/api/users/${u.id}`, { method: "PATCH", json: { disabled: !u.disabled } }))}>{u.disabled ? "Unblock" : "Block"}</Button></span>}</td></tr>)}</tbody></table></div>}
    {form && <Dialog title={form === "add" ? "Add user" : `Reset password for ${form.name}`} onClose={() => setForm(null)}><form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); const json = Object.fromEntries(new FormData(e.currentTarget)); void run(() => (form === "add" ? api("/api/users", { json }) : api(`/api/users/${form.id}`, { method: "PATCH", json }))); }}>
      {form === "add" && <><Field label="Name">{(i) => <input id={i} name="name" className="input" required />}</Field><Field label="Email">{(i) => <input id={i} name="email" type="email" className="input" required />}</Field><Field label="Role">{(i) => <select id={i} name="role" className="input" defaultValue="operator">{ROLES.map(([r, t]) => <option key={r} value={r}>{t}</option>)}</select>}</Field></>}
      <Field label="Password" hint="At least 10 characters. They can change it under their name.">{(i) => <input id={i} name="password" type="text" autoComplete="off" minLength={10} className="input" required />}</Field>
      {error && <Notice tone="bad">{error}</Notice>}<div className="flex justify-end gap-2"><Button onClick={() => setForm(null)}>Cancel</Button><Button look="primary" type="submit">Save</Button></div></form></Dialog>}</>;
}
