import { InvoiceListView } from "@/components/invoice-list";
import { requireUser } from "@/lib/session";
export default async function Page() { return <InvoiceListView canEdit={(await requireUser()).role !== "viewer"} />; }
