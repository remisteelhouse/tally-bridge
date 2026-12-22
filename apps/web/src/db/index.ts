import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

// The server and Next bundle this file separately; one pool is shared through globalThis.
const g = globalThis as unknown as { __tbPool?: Pool };
function pool(): Pool {
  if (!g.__tbPool) {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
    g.__tbPool = new Pool({ connectionString: process.env.DATABASE_URL, max: 15, connectionTimeoutMillis: 10_000 });
    g.__tbPool.on("error", (e) => console.error(JSON.stringify({ level: "error", msg: "Idle database connection failed", error: e.message })));
  }
  return g.__tbPool;
}
type Db = NodePgDatabase<typeof schema>;
let instance: Db | undefined;
/** Connects on first use, so `next build` needs no database. */
export const db = new Proxy({} as Db, { get: (_t, p) => { instance ??= drizzle(pool(), { schema }); const v = Reflect.get(instance, p) as unknown; return typeof v === "function" ? v.bind(instance) : v; } });
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export const closeDb = () => g.__tbPool?.end();
export * from "./schema";
