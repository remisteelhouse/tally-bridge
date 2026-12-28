import { connectors, db } from "@/db";
import { sha256 } from "@/lib/auth";
import { learnFromTally } from "@/lib/companies";
import { refreshOpenInvoices, trackedPis } from "@/lib/invoices";
import { claimNext, failJob, finishJob, requeueSent, sweep } from "@/lib/jobs";
import { clientMessageSchema, CLOSE, MAX_MESSAGE_BYTES, PROTOCOL_VERSION, type ServerMessage } from "@tally-bridge/shared";
import { and, eq, isNull } from "drizzle-orm";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";

type Live = { ws: WebSocket; id: string; name: string; instanceId: string | null; busy: boolean; alive: boolean; ready: boolean; /** The PI list last sent, or null when this connector doesn't show one. */ pis: string | null };
const say = (level: string, msg: string, extra?: object) => console.log(JSON.stringify({ level, msg, ...extra }));

/** The server end of the connector link. Connectors dial out to here, so the Tally computer needs no open ports. */
export class Hub {
  private wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: true });
  private live = new Map<string, Live>();
  private timers: NodeJS.Timeout[] = [];
  private closing = false;

  start() {
    const every = (ms: number, fn: () => Promise<void>) => { let on = false; this.timers.push(setInterval(() => { if (on) return; on = true; fn().catch((e) => say("error", "Hub task failed", { error: String(e) })).finally(() => { on = false; }); }, ms)); };
    every(1000, async () => { await Promise.all([...this.live.values()].map((c) => this.pump(c))); });
    every(3000, async () => { await Promise.all([...this.live.values()].map((c) => this.sharePis(c))); });
    every(20_000, async () => this.heartbeat());
    every(30_000, sweep);
  }
  async stop() { this.closing = true; this.timers.forEach(clearInterval); for (const c of this.live.values()) c.ws.close(1012); }

  async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const token = req.headers.authorization?.match(/^Bearer ([\w-]{20,100})$/)?.[1];
    const refuse = (line: string) => { socket.write(`HTTP/1.1 ${line}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    socket.on("error", () => socket.destroy());
    if (this.closing) return refuse("503 Service Unavailable");
    try {
      const [c] = token ? await db.select().from(connectors).where(and(eq(connectors.tokenHash, sha256(token)), isNull(connectors.revokedAt))) : [];
      if (!c) return refuse("401 Unauthorized");
      this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws, c.id, c.name));
    } catch (e) { say("error", "Connector sign-in failed", { error: String(e) }); refuse("503 Service Unavailable"); }
  }

  private accept(ws: WebSocket, id: string, name: string) {
    const c: Live = { ws, id, name, instanceId: null, busy: false, alive: true, ready: false, pis: null };
    // Messages are handled strictly in order.
    let chain = Promise.resolve();
    const hello = setTimeout(() => ws.close(CLOSE.BAD_VERSION), 15_000);
    ws.on("pong", () => { c.alive = true; });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => { clearTimeout(hello); if (this.live.get(id) === c) { this.live.delete(id); say("info", "Connector disconnected", { name }); void db.update(connectors).set({ lastSeenAt: null }).where(eq(connectors.id, id)).catch(() => undefined); } });
    ws.on("message", (raw) => { c.alive = true; chain = chain.then(() => this.receive(c, raw.toString(), hello)).catch((e) => say("error", "Connector message failed", { name, error: String(e) })); });
  }
  private send(c: Live, m: ServerMessage) { if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(m)); }

  private async receive(c: Live, raw: string, hello: NodeJS.Timeout) {
    const p = clientMessageSchema.safeParse(JSON.parse(raw));
    if (!p.success) return say("warn", "Unreadable connector message", { name: c.name, problem: p.error.issues[0]?.message });
    const m = p.data;
    if (m.t === "hello") {
      clearTimeout(hello);
      if (m.protocol !== PROTOCOL_VERSION) return c.ws.close(CLOSE.BAD_VERSION);
      const other = this.live.get(c.id);
      if (other && other !== c) {
        // The same computer coming back replaces its old line; a second computer with a copied token is turned away.
        if (other.instanceId !== m.instanceId && other.alive) return c.ws.close(CLOSE.IN_USE);
        this.live.delete(c.id); other.ws.close(CLOSE.REPLACED);
      }
      c.instanceId = m.instanceId;
      this.live.set(c.id, c);
      await db.update(connectors).set({ hostname: m.hostname, version: m.version, lastSeenAt: new Date() }).where(eq(connectors.id, c.id));
      await requeueSent(c.id);
      this.send(c, { t: "welcome", connectorName: c.name });
      c.ready = true;
      if (m.features?.includes("pis")) { c.pis = ""; await this.sharePis(c); }
      say("info", "Connector connected", { name: c.name, hostname: m.hostname });
    } else if (this.live.get(c.id) !== c) return;
    else if (m.t === "status") {
      await db.update(connectors).set({ status: m.status, lastSeenAt: new Date() }).where(eq(connectors.id, c.id));
      await learnFromTally(c.id, m.status);
    }
    else {
      c.busy = false;
      if (m.t === "error") await failJob(m.jobId, m.error, c.id);
      else {
        let companyId: string | null = null;
        try { companyId = await finishJob(c.id, m.jobId, m.result); }
        catch (e) {
          say("error", "Job result couldn't be saved", { jobId: m.jobId, error: String(e) });
          // Not acknowledged, so a voucher's result will be offered again.
          return failJob(m.jobId, { code: "UNCERTAIN", message: `The answer from Tally couldn't be saved: ${e instanceof Error ? e.message.slice(0, 200) : "unknown problem"}. Try again.`, retryable: true }, c.id);
        }
        if (companyId) await refreshOpenInvoices(companyId);
      }
      this.send(c, { t: "ack", jobId: m.jobId });
      await this.sharePis(c);
      await this.pump(c);
    }
  }

  /** Sends the pending and resolved PIs when something about them changed. */
  private async sharePis(c: Live) {
    if (c.pis === null || !c.ready || c.ws.readyState !== c.ws.OPEN) return;
    const list = await trackedPis(c.id), text = JSON.stringify(list);
    if (text === c.pis) return;
    c.pis = text;
    this.send(c, { t: "pis", list });
  }

  private async pump(c: Live) {
    if (!c.ready || c.busy || c.ws.readyState !== c.ws.OPEN) return;
    c.busy = true;
    try {
      const job = await claimNext(c.id);
      if (!job) { c.busy = false; return; }
      this.send(c, { t: "job", id: job.id, job: { type: job.type, payload: job.payload } as never });
    } catch (e) { c.busy = false; throw e; }
  }

  private async heartbeat() {
    for (const c of this.live.values()) {
      if (!c.alive) { c.ws.terminate(); continue; }
      c.alive = false; c.ws.ping();
      const [row] = await db.update(connectors).set({ lastSeenAt: new Date() }).where(and(eq(connectors.id, c.id), isNull(connectors.revokedAt))).returning({ id: connectors.id });
      if (!row) c.ws.close(CLOSE.UNAUTHORIZED);
    }
  }
}
