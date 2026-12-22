import { route } from "@/lib/http";
import { discardInvoice, invoiceDetail, saveInvoice } from "@/lib/invoices";
import { invoiceDataSchema, mappingSchema } from "@tally-bridge/shared";
import { z } from "zod";
const patch = z.object({ version: z.number().int(), data: invoiceDataSchema.optional(), mapping: mappingSchema.optional(), companyId: z.uuid().optional() });
export const GET = route("viewer", async ({ params }) => invoiceDetail(params.id!));
export const PATCH = route("operator", async ({ req, params, user }) => {
  const { version, ...p } = patch.parse(await req.json());
  await saveInvoice(params.id!, version, p, user);
  return invoiceDetail(params.id!);
});
export const DELETE = route("operator", async ({ params, user }) => discardInvoice(params.id!, user));
