import { route } from "@/lib/http";
import { cancelPosting } from "@/lib/invoices";
export const POST = route("operator", async ({ params, user }) => cancelPosting(params.id!, user));
