import { route } from "@/lib/http";
import { postInvoice } from "@/lib/invoices";
import { z } from "zod";
const body = z.object({ version: z.number().int(), confirm: z.boolean().default(false), allowDuplicate: z.boolean().default(false) });
export const POST = route("operator", async ({ req, params, user }) => postInvoice(params.id!, body.parse(await req.json()), user));
