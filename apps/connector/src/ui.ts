import express from "express";
import { z } from "zod";
import type { Bridge } from "./bridge";
import { socketUrl, UI_PORT, VERSION, type ConfigStore } from "./config";
import { log, recent } from "./log";
import { PAGE } from "./page";

/** Setup and status page. Only this computer can open it. */
export function startUi(bridge: Bridge, config: ConfigStore, port = UI_PORT) {
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    // Checking Host and Origin stops other websites from reaching this page through the browser.
    const allowed = [`localhost:${port}`, `127.0.0.1:${port}`];
    const origin = req.headers.origin;
    if (!allowed.includes(req.headers.host ?? "") || (origin && !allowed.some((h) => origin === `http://${h}`))) return void res.status(403).send("Forbidden");
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'");
    next();
  });
  app.use(express.json({ limit: "20kb" }));
  app.get("/", (_req, res) => { res.type("html").send(PAGE); });
  app.get("/api/status", (_req, res) => {
    const { serverUrl, token, tallyHost, tallyPort } = config.value;
    res.json({ version: VERSION, link: bridge.link, tally: bridge.status, config: { serverUrl, tallyHost, tallyPort, hasToken: !!token }, log: recent.slice(-40).reverse() });
  });
  const body = z.object({ serverUrl: z.string().trim().min(1), token: z.string().trim(), tallyHost: z.string().trim().min(1), tallyPort: z.coerce.number().int().min(1).max(65535) });
  app.post("/api/config", async (req, res) => {
    const p = body.safeParse(req.body);
    if (!p.success) return void res.status(400).json({ error: "Fill in every field. The port is a number, normally 9000." });
    try { socketUrl(p.data.serverUrl); } catch (e) { return void res.status(400).json({ error: e instanceof Error && e.message.startsWith("The web app") ? e.message : "The web app address isn't valid." }); }
    const { token, ...rest } = p.data;
    config.save({ ...rest, ...(token ? { token } : {}) });
    log.info("Settings saved");
    bridge.reconnect();
    await bridge.refreshStatus();
    res.json({ ok: true });
  });
  const server = app.listen(port, "127.0.0.1", () => log.info(`Setup page: http://localhost:${port}`));
  server.on("error", (e) => log.error(`Setup page couldn't start: ${e.message}`));
  return server;
}
