import { route } from "@/lib/http";
import { reopenInvoice } from "@/lib/invoices";
export const POST = route("operator", async ({ params, user }) => reopenInvoice(params.id!, user));
