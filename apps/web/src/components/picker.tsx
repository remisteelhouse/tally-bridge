"use client";
import { useApi } from "@/lib/client";
import type { Origin } from "@/lib/resolve";
import type { MasterKind, Suggestion } from "@tally-bridge/shared";
import { useDeferredValue, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

type Option = { guid: string; name: string; detail?: string | null };
type Props = {
  companyId: string; kind: MasterKind; filter?: string; label: string; value: string | null; name?: string | undefined; origin?: Origin | undefined; suggestions?: Suggestion[] | undefined;
  disabled?: boolean; placeholder?: string; onPick: (guid: string | null) => void; onCreate?: (() => void) | undefined; clearable?: boolean;
};
/** Searches Tally's own list. Shows likely matches before anything is typed. */
export function Picker({ companyId, kind, filter, label, value, name, origin, suggestions = [], disabled, placeholder = "Choose", onPick, onCreate, clearable }: Props) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const query = useDeferredValue(q);
  const box = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const { data, error } = useApi<{ rows: Option[]; total: number }>(open ? `/api/companies/${companyId}/masters?${new URLSearchParams({ kind, q: query, ...(filter ? { filter } : {}) })}` : null, { keepPreviousData: true });
  const likely: Option[] = q ? [] : suggestions;
  const rest = (data?.rows ?? []).filter((r) => !likely.some((l) => l.guid === r.guid));
  const options = [...likely, ...rest];
  useEffect(() => {
    if (!open) return;
    input.current?.focus({ preventScroll: true });
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  useEffect(() => { document.getElementById(`${id}-${at}`)?.scrollIntoView({ block: "nearest" }); }, [at, id]);
  const [place, setPlace] = useState<CSSProperties>({});
  // Fixed to the window, or the scrolling table around it would cut the list off.
  useLayoutEffect(() => {
    if (!open) return;
    const move = () => {
      const r = button.current!.getBoundingClientRect(), width = Math.min(Math.max(r.width, 320), innerWidth - 16), below = innerHeight - r.bottom;
      setPlace({ width, left: Math.max(8, Math.min(r.left, innerWidth - width - 8)), ...(below < 380 && r.top > below ? { bottom: innerHeight - r.top + 4 } : { top: r.bottom + 4 }) });
    };
    move();
    addEventListener("scroll", move, true); addEventListener("resize", move);
    return () => { removeEventListener("scroll", move, true); removeEventListener("resize", move); };
  }, [open]);
  const close = () => { setOpen(false); setQ(""); setAt(0); button.current?.focus(); };
  const choose = (o: Option | undefined) => { if (o) { onPick(o.guid); close(); } };
  const tone = !value ? "border-bad/60 text-bad" : origin === "guess" ? "border-warn bg-warn-bg" : "border-field";
  return <div ref={box} className="relative min-w-0">
    <button ref={button} type="button" disabled={disabled} aria-haspopup="listbox" aria-expanded={open} aria-label={`${label}: ${name ?? "not chosen"}${origin === "guess" ? ", suggested" : ""}`} onClick={() => setOpen(!open)}
      className={`flex w-full items-center justify-between gap-2 rounded border bg-white px-2.5 py-1.5 text-left disabled:cursor-not-allowed disabled:border-line disabled:bg-page disabled:text-mute ${clearable && !value ? "border-field text-mute" : tone}`}>
      <span className="min-w-0 [overflow-wrap:anywhere]">{value ? name ?? "Not in Tally any more" : placeholder}</span>
      {origin === "guess" ? <span className="shrink-0 text-xs font-semibold text-warn">Suggested</span> : <span aria-hidden className="shrink-0 text-mute">▾</span>}
    </button>
    {open && <div style={place} className="fixed z-20 rounded-md border border-field bg-white shadow-lg">
      <div className="p-2"><input ref={input} className="input" role="combobox" aria-expanded aria-controls={id} aria-activedescendant={options[at] ? `${id}-${at}` : undefined} aria-label={`Search ${label}`} placeholder="Search Tally" value={q}
        onChange={(e) => { setQ(e.target.value); setAt(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setAt(Math.min(at + 1, options.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setAt(Math.max(at - 1, 0)); }
          else if (e.key === "Enter") { e.preventDefault(); choose(options[at]); }
          else if (e.key === "Escape") { e.stopPropagation(); close(); }
          else if (e.key === "Tab") setOpen(false);
        }} /></div>
      <ul id={id} role="listbox" aria-label={label} className="max-h-64 overflow-auto border-t border-line py-1">
        {options.map((o, i) => <li key={o.guid} id={`${id}-${i}`} role="option" aria-selected={o.guid === value} onPointerDown={(e) => { e.preventDefault(); choose(o); }} onPointerMove={() => setAt(i)}
          className={`flex justify-between gap-3 px-3 py-1.5 ${i === at ? "bg-wash" : ""} ${i === likely.length && i > 0 ? "border-t border-line" : ""}`}>
          <span className={`[overflow-wrap:anywhere] ${o.guid === value ? "font-semibold" : ""}`}>{o.name}</span><span className="shrink-0 text-sm text-mute">{o.detail}</span></li>)}
        {!options.length && <li className="px-3 py-2 text-mute">{error ? error.message : !data ? "Loading" : q ? `Nothing in Tally matches “${q}”` : "Nothing synced from Tally yet"}</li>}
        {data && data.total > data.rows.length && <li className="px-3 py-2 text-sm text-mute">{data.total - data.rows.length} more. Type to narrow down.</li>}
      </ul>
      {(onCreate || (clearable && value)) && <div className="flex gap-4 border-t border-line p-2">
        {onCreate && <button type="button" className="rounded px-1 font-semibold text-navy hover:underline" onClick={() => { setOpen(false); onCreate(); }}>Create in Tally</button>}
        {clearable && value && <button type="button" className="rounded px-1 text-mute hover:underline" onClick={() => { onPick(null); close(); }}>Clear</button>}
      </div>}
    </div>}
  </div>;
}
