import { db, invoiceFiles } from "@/db";
import { HttpError, route } from "@/lib/http";
import { getInvoice } from "@/lib/invoices";
import { eq } from "drizzle-orm";
export const GET = route("viewer", async ({ params }) => {
  const i = await getInvoice(params.id!);
  const [f] = await db.select().from(invoiceFiles).where(eq(invoiceFiles.invoiceId, i.id));
  if (!f) throw new HttpError(404, "The file is missing.");
  return new Response(new Uint8Array(f.bytes), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(i.fileName)}`, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" } });
});
