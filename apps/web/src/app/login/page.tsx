"use client";
import { Button, Field, Notice } from "@/components/ui";
import { api } from "@/lib/client";
import { useState } from "react";
export default function Login() {
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setBusy(true); setError("");
    try { await api("/api/auth/login", { json: Object.fromEntries(new FormData(e.currentTarget)) }); location.assign("/"); } catch (x) { setError((x as Error).message); setBusy(false); }
  };
  return <main className="grid min-h-dvh place-items-center p-4"><form onSubmit={submit} className="card grid w-full max-w-sm gap-4 p-6">
    <h1 className="text-xl font-semibold text-navy">Sign in to TallyBridge</h1>
    <Field label="Email">{(id) => <input id={id} name="email" type="email" autoComplete="username" required className="input" />}</Field>
    <Field label="Password">{(id) => <input id={id} name="password" type="password" autoComplete="current-password" required className="input" />}</Field>
    {error && <Notice tone="bad">{error}</Notice>}
    <Button type="submit" look="primary" disabled={busy}>Sign in</Button>
  </form></main>;
}
