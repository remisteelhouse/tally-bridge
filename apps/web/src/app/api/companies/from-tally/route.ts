import { addFromTally } from "@/lib/companies";
import { route } from "@/lib/http";
import { z } from "zod";
const body = z.object({ connectorId: z.uuid(), tallyName: z.string().min(1).max(300) });
export const POST = route("admin", async ({ req, user }) => { const b = body.parse(await req.json()); return { id: await addFromTally(b.connectorId, b.tallyName, user) }; });
