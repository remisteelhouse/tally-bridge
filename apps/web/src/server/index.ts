import { closeDb, db, users } from "@/db";
import { hashPassword } from "@/lib/auth";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import next from "next";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Hub } from "./hub";

const here = dirname(fileURLToPath(import.meta.url));
const root = [resolve(here, ".."), resolve(here, "../..")].find((d) => existsSync(resolve(d, "drizzle")))!;
if (existsSync(resolve(root, ".env"))) process.loadEnvFile(resolve(root, ".env"));
const dev = process.env.NODE_ENV !== "production";
const port = Number(process.env.PORT ?? 3000);
const log = (level: string, msg: string, extra?: object) => console.log(JSON.stringify({ level, msg, ...extra }));

if (!process.env.DATABASE_URL) { log("error", "DATABASE_URL is not set"); process.exit(1); }
if (!dev && !process.env.APP_URL) { log("error", "APP_URL is not set"); process.exit(1); }

await db.transaction(async (tx) => { await tx.execute(sql`select pg_advisory_xact_lock(727274)`); await migrate(db, { migrationsFolder: resolve(root, "drizzle") }); });
const [any] = await db.select({ id: users.id }).from(users).limit(1);
if (!any) {
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
  if (!email || !password || password.length < 10) { log("error", "There are no users yet. Set ADMIN_EMAIL and ADMIN_PASSWORD (10 characters or more) and start again."); process.exit(1); }
  await db.insert(users).values({ email: email.trim().toLowerCase(), name: "Administrator", role: "admin", passwordHash: await hashPassword(password) }).onConflictDoNothing();
  log("info", "Created the first administrator", { email });
}

const hub = new Hub();
const server = createServer((req, res) => void handle(req, res));
const app = next({ dev, dir: root });
await app.prepare();
const handle = app.getRequestHandler();
server.on("upgrade", (req, socket, head) => {
  if (req.url === "/ws/connector") void hub.upgrade(req, socket, head);
  // In development Next listens here too, for hot reload.
  else if (!dev) socket.destroy();
});
server.requestTimeout = 120_000;
server.listen(port, () => { log("info", `Listening on port ${port}`); hub.start(); });

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  log("info", "Stopping");
  setTimeout(() => process.exit(1), 15_000).unref();
  await hub.stop();
  server.close(async () => { await closeDb(); process.exit(0); });
  server.closeIdleConnections();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
process.on("unhandledRejection", (e) => log("error", "Unhandled rejection", { error: String(e) }));
