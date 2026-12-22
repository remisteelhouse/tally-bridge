"use client";
import { Button, Field, Notice, PageTitle } from "@/components/ui";
import { api } from "@/lib/client";
import { useState } from "react";
export default function Account() {
  const [msg, setMsg] = useState<{ tone: "good" | "bad"; text: string } | null>(null);
  return <div className="mx-auto max-w-md"><PageTitle>Change password</PageTitle><form className="card grid gap-4 p-5" onSubmit={async (e) => { e.preventDefault(); const f = e.currentTarget; try { await api("/api/auth/password", { json: Object.fromEntries(new FormData(f)) }); f.reset(); setMsg({ tone: "good", text: "Password changed. Other devices were signed out." }); } catch (x) { setMsg({ tone: "bad", text: (x as Error).message }); } }}>
    <Field label="Current password">{(i) => <input id={i} name="current" type="password" autoComplete="current-password" className="input" required />}</Field><Field label="New password" hint="At least 10 characters">{(i) => <input id={i} name="next" type="password" autoComplete="new-password" minLength={10} className="input" required />}</Field>
    {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}<Button type="submit" look="primary">Change password</Button></form></div>;
}
