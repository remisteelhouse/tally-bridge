import { InvoiceReview } from "@/components/invoice-review";
import { aiConfigured } from "@/lib/extract/gemini";
import { requireUser } from "@/lib/session";
export const metadata = { title: "Invoice" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  return <InvoiceReview id={(await params).id} canEdit={u.role !== "viewer"} admin={u.role === "admin"} ai={aiConfigured()} />;
}
