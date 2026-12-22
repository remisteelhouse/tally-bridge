"use client";
import type { Role } from "@/db/schema";
import { api, useApi } from "@/lib/client";
import type { CompanyRow } from "@/lib/companies";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Online } from "./ui";
const LINKS: [string, string, boolean][] = [["/", "Invoices", false], ["/companies", "Companies", false], ["/connectors", "Connectors", false], ["/users", "Users", true], ["/activity", "Activity", true]];
export function Nav({ name, role }: { name: string; role: Role }) {
  const path = usePathname();
  const { data } = useApi<CompanyRow[]>("/api/companies", { refreshInterval: 10_000 });
  return <header className="border-b border-line bg-white"><div className="mx-auto flex max-w-[1500px] flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2.5">
    <Link href="/" className="text-lg font-semibold text-navy">TallyBridge</Link>
    <nav aria-label="Main" className="flex flex-wrap gap-1">{LINKS.filter((l) => !l[2] || role === "admin").map(([href, label]) => {
      const on = href === "/" ? path === "/" || path.startsWith("/invoices") : path.startsWith(href);
      return <Link key={href} href={href} aria-current={on ? "page" : undefined} className={`rounded px-3 py-1.5 font-medium ${on ? "bg-wash text-navy" : "text-mute hover:text-ink"}`}>{label}</Link>;
    })}</nav>
    <div className="ml-auto flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
      {data?.map((c) => <span key={c.id} title={c.openInTally ? "Open in Tally" : c.connectorOnline ? "The Tally computer is on, but this company isn't open" : "The Tally computer is offline"}><Online on={c.openInTally}>{c.name}<span className="sr-only">{c.openInTally ? ": open in Tally" : ": not available"}</span></Online></span>)}
      <Link href="/account" className="font-medium text-mute hover:text-ink">{name}</Link>
      <button type="button" className="font-medium text-mute hover:text-ink" onClick={async () => { await api("/api/auth/logout", { method: "POST" }).catch(() => undefined); location.assign("/login"); }}>Sign out</button>
    </div></div></header>;
}
