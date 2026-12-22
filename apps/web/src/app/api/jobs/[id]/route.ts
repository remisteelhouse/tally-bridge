import { db, jobs } from "@/db";
import { HttpError, route } from "@/lib/http";
import { eq } from "drizzle-orm";
export const GET = route("viewer", async ({ params }) => {
  const [j] = await db.select({ status: jobs.status, type: jobs.type, result: jobs.result, error: jobs.error }).from(jobs).where(eq(jobs.id, params.id!));
  if (!j) throw new HttpError(404, "Not found.");
  return j;
});
