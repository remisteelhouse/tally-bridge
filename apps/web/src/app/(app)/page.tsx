import { InvoiceListView } from "@/components/invoice-list";
import { requireUser } from "@/lib/session";
export default async function Page() { const u = await requireUser(); return <InvoiceListView canEdit={u.role !== "viewer"} admin={u.role === "admin"} />; }
