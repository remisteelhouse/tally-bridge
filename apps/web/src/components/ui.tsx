"use client";
import type { InvoiceStatus } from "@/db/schema";
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";

const LOOK = {
  primary: "bg-navy text-white hover:bg-navy-deep border-navy disabled:bg-field disabled:border-field",
  plain: "bg-white text-ink border-field hover:bg-wash disabled:text-mute",
  danger: "bg-white text-bad border-bad/50 hover:bg-bad-bg",
  quiet: "border-transparent text-navy hover:bg-wash disabled:text-mute",
};
export function Button({ look = "plain", small, className = "", ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: keyof typeof LOOK; small?: boolean }) {
  return <button type="button" {...p} className={`inline-flex items-center justify-center gap-1.5 rounded border font-semibold whitespace-nowrap disabled:cursor-not-allowed ${small ? "px-2.5 py-1 text-sm" : "px-3.5 py-2"} ${LOOK[look]} ${className}`} />;
}
export function Notice({ tone, children, action }: { tone: "good" | "warn" | "bad" | "info"; children: ReactNode; action?: ReactNode }) {
  const c = { good: "bg-good-bg text-good", warn: "bg-warn-bg text-warn", bad: "bg-bad-bg text-bad", info: "bg-wash text-navy" }[tone];
  return <div role={tone === "bad" ? "alert" : "status"} className={`flex flex-wrap items-center justify-between gap-3 rounded-md px-4 py-3 ${c}`}><div className="min-w-0 flex-1 basis-60 [overflow-wrap:anywhere]">{children}</div>{action}</div>;
}
const STATUS: Record<InvoiceStatus, [string, string]> = {
  needs_review: ["Needs review", "bg-warn-bg text-warn"], ready: ["Ready", "bg-wash text-navy"], posting: ["Sending", "bg-wash text-navy"],
  posted: ["In Tally", "bg-good-bg text-good"], failed: ["Failed", "bg-bad-bg text-bad"], discarded: ["Discarded", "bg-page text-mute"],
};
export const StatusBadge = ({ status }: { status: InvoiceStatus }) => <span className={`inline-block rounded px-2 py-0.5 text-sm font-semibold whitespace-nowrap ${STATUS[status][1]}`}>{STATUS[status][0]}</span>;
export function Online({ on, children }: { on: boolean; children: ReactNode }) {
  return <span className={`inline-flex items-center gap-2 ${on ? "text-good" : "text-mute"}`}><span aria-hidden className={`size-2 rounded-full ${on ? "bg-good" : "border border-mute"}`} />{children}</span>;
}
export function Field({ label, hint, error, children, className = "" }: { label: string; hint?: string; error?: string | undefined; children: (id: string) => ReactNode; className?: string }) {
  const id = useId();
  return <div className={className}><label htmlFor={id} className="mb-1 block text-sm font-semibold">{label}</label>{children(id)}{error ? <p className="mt-1 text-sm text-bad">{error}</p> : hint ? <p className="mt-1 text-sm text-mute">{hint}</p> : null}</div>;
}
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }} className="m-auto w-full max-w-lg rounded-md border border-line bg-white p-0 text-ink backdrop:bg-ink/40">
    <div className="p-5"><h2 id={id} className="mb-4 text-lg font-semibold">{title}</h2>{children}</div>
  </dialog>;
}
/** Asks before something that can't be undone, and stays open to say why when it didn't work. */
export function Confirm({ title, action, children, onConfirm, onClose }: { title: string; action: string; children: ReactNode; onConfirm: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const go = async () => { setBusy(true); setError(""); try { await onConfirm(); } catch (e) { setError((e as Error).message); setBusy(false); } };
  return <Dialog title={title} onClose={onClose}><div className="grid gap-4">{children}{error && <Notice tone="bad">{error}</Notice>}
    <div className="flex justify-end gap-2"><Button onClick={onClose}>Keep</Button><Button look="danger" disabled={busy} onClick={go}>{busy ? "Deleting" : action}</Button></div></div></Dialog>;
}
export const PageTitle = ({ children, action }: { children: ReactNode; action?: ReactNode }) => <div className="mb-5 flex flex-wrap items-center justify-between gap-3"><h1 className="text-2xl font-semibold">{children}</h1>{action}</div>;
export const Loading = () => <p className="py-10 text-center text-mute" role="status">Loading</p>;
export const when = (d: string | null | undefined) => (d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "Never");
export const day = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split("-").reverse().join("-") : iso);
