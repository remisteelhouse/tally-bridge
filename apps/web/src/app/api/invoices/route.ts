import { companies, db, invoices } from "@/db";
import { HttpError, route } from "@/lib/http";
import { uploadInvoice } from "@/lib/invoices";
import { and, count, desc, eq, ilike, inArray, ne, or, type SQL } from "drizzle-orm";
import { z } from "zod";
const PAGE = 50;
const query = z.object({ status: z.enum(["all", "open", "ready", "posting", "posted", "failed", "discarded"]).catch("all"), company: z.uuid().optional().catch(undefined), q: z.string().max(100).catch(""), page: z.coerce.number().int().min(1).max(10_000).catch(1) });
export const GET = route("viewer", async ({ req }) => {
  const f = query.parse(Object.fromEntries(req.nextUrl.searchParams));
  const like = `%${f.q.replace(/[\\%_]/g, "\\$&")}%`;
  const scope = and(f.company ? eq(invoices.companyId, f.company) : undefined, f.q ? or(ilike(invoices.piNumber, like), ilike(invoices.buyerName, like), ilike(invoices.fileName, like)) : undefined);
  const byStatus: SQL | undefined = f.status === "all" ? ne(invoices.status, "discarded") : f.status === "open" ? eq(invoices.status, "needs_review") : inArray(invoices.status, [f.status]);
  const [rows, counts] = await Promise.all([
    db.select({ id: invoices.id, status: invoices.status, version: invoices.version, piNumber: invoices.piNumber, buyerName: invoices.buyerName, invoiceDate: invoices.invoiceDate, grandTotal: invoices.grandTotal, fileName: invoices.fileName, companyName: companies.name, tally: invoices.tally, postError: invoices.postError, createdAt: invoices.createdAt })
      .from(invoices).leftJoin(companies, eq(companies.id, invoices.companyId)).where(and(scope, byStatus)).orderBy(desc(invoices.createdAt), desc(invoices.id)).limit(PAGE + 1).offset((f.page - 1) * PAGE),
    db.select({ status: invoices.status, n: count() }).from(invoices).where(scope).groupBy(invoices.status),
  ]);
  return { rows: rows.slice(0, PAGE), more: rows.length > PAGE, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) };
});
export type InvoiceList = { rows: { id: string; status: import("@/db").InvoiceStatus; version: number; piNumber: string; buyerName: string; invoiceDate: string; grandTotal: string; fileName: string; companyName: string | null; tally: import("@tally-bridge/shared").VoucherResult | null; postError: import("@tally-bridge/shared").JobError | null; createdAt: string }[]; more: boolean; counts: Record<string, number> };

export const POST = route("operator", async ({ req, user }) => {
  if (Number(req.headers.get("content-length") ?? 0) > 11 * 1024 * 1024) throw new HttpError(413, "The file is larger than 10 MB.");
  const file = (await req.formData()).get("file");
  if (!(file instanceof File)) throw new HttpError(400, "Choose a PDF file.");
  return uploadInvoice(file, user);
});
