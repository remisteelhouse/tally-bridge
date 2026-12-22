import { route } from "@/lib/http";
import { invoiceDetail, rereadInvoice } from "@/lib/invoices";
import { z } from "zod";
const body = z.object({ version: z.number().int() });
export const POST = route("operator", async ({ req, params, user }) => { await rereadInvoice(params.id!, body.parse(await req.json()).version, user); return invoiceDetail(params.id!); });
