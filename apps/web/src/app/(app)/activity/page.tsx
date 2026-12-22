"use client";
import { actionText, detailText, type Entry } from "@/components/history";
import { Button, Loading, PageTitle, when } from "@/components/ui";
import { useApi } from "@/lib/client";
import Link from "next/link";
import { useState } from "react";
export default function Activity() {
  const [before, setBefore] = useState<number | null>(null);
  const { data } = useApi<Entry[]>(`/api/audit${before ? `?before=${before}` : ""}`, { keepPreviousData: true });
  return <><PageTitle>Activity</PageTitle>{!data ? <Loading /> : <div className="card overflow-x-auto"><table className="w-full min-w-[640px]"><thead><tr><th className="th">When</th><th className="th">Who</th><th className="th">What</th><th className="th">Details</th></tr></thead>
    <tbody>{data.map((e) => <tr key={e.id}><td className="td whitespace-nowrap">{when(e.at)}</td><td className="td">{e.who}</td><td className="td">{e.action.startsWith("invoice.") ? <Link className="text-navy hover:underline" href={`/invoices/${e.entityId}`}>{actionText(e.action)}</Link> : actionText(e.action)}</td><td className="td text-mute">{detailText(e)}</td></tr>)}</tbody></table></div>}
    <div className="mt-3 flex justify-end gap-2">{before && <Button small onClick={() => setBefore(null)}>Newest</Button>}<Button small disabled={!data || data.length < 100} onClick={() => setBefore(data!.at(-1)!.id)}>Older</Button></div></>;
}
