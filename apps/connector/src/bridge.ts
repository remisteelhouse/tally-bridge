import { CLOSE, MAX_MESSAGE_BYTES, PROTOCOL_VERSION, serverMessageSchema, type ClientMessage, type ConnectorStatus, type Job } from "@tally-bridge/shared";
import { hostname } from "node:os";
import WebSocket from "ws";
import { socketUrl, VERSION, type ConfigStore } from "./config";
import { Journal } from "./journal";
import { log } from "./log";
import { BridgeError, TallyClient } from "./tally/client";
import { createMaster, readMasters } from "./tally/masters";
import { PiStore } from "./pis";
import { postVoucher } from "./tally/voucher";

const STATUS_EVERY = 15_000;
const SILENCE_LIMIT = 60_000;

type Link = { state: "unconfigured" | "connecting" | "online" | "offline"; detail: string };

/** Network errors in words an office can act on. */
function explain(e: NodeJS.ErrnoException): string {
  const code = e.code ?? "";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "The web app address wasn't found. Check the internet connection and the address in Settings.";
  if (/CERT|SSL|TLS|SIGNATURE|ALTNAME/.test(code)) return `The web app's security certificate wasn't accepted (${code}).`;
  if (["ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "ECONNRESET"].includes(code) || /timed out/.test(e.message)) return "The web app isn't answering. Trying again.";
  return `The web app can't be reached: ${e.message}`;
}

/** Keeps the connection to the web app and runs its jobs against Tally, one at a time. */
export class Bridge {
  readonly tally: TallyClient;
  private ws: WebSocket | null = null;
  private attempt = 0;
  private retryTimer: NodeJS.Timeout | undefined;
  private statusTimer: NodeJS.Timeout | undefined;
  private watchdog: NodeJS.Timeout | undefined;
  private queue: Promise<void> = Promise.resolve();
  private running = new Set<string>();
  private stopped = false;
  private details = new Map<string, { gstin?: string; state?: string }>();
  status: ConnectorStatus = { tallyReachable: false, companies: [], error: null };
  private current: Link = { state: "unconfigured", detail: "" };
  get link() { return this.current; }
  private set link(l: Link) { this.current = l; this.onChange(); }
  /** Something the window shows is different now. */
  onChange: () => void = () => undefined;
  readonly pis: PiStore;

  constructor(private config: ConfigStore, private journal: Journal) {
    this.tally = new TallyClient(() => ({ host: config.value.tallyHost, port: config.value.tallyPort }));
    this.pis = new PiStore(config.dir, journal);
  }

  start() {
    this.connect();
    const loop = async () => {
      if (!this.running.size) await this.refreshStatus();
      if (!this.stopped) this.statusTimer = setTimeout(loop, STATUS_EVERY);
    };
    void loop();
  }
  async stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer); clearTimeout(this.statusTimer); clearTimeout(this.watchdog);
    // Let a voucher that is on its way to Tally finish.
    await Promise.race([this.queue, new Promise((r) => setTimeout(r, 20_000))]);
    this.ws?.close(1000);
  }
  reconnect() { this.attempt = 0; clearTimeout(this.retryTimer); const old = this.ws; this.ws = null; old?.terminate(); this.connect(); }

  async refreshStatus(): Promise<ConnectorStatus> {
    const was = JSON.stringify(this.status);
    try { this.status = { tallyReachable: true, companies: await this.companies(), error: null }; }
    catch (e) { this.status = { tallyReachable: false, companies: [], error: e instanceof Error ? e.message : String(e) }; }
    if (JSON.stringify(this.status) !== was) {
      log.info(this.status.tallyReachable ? `Tally is reachable. Open companies: ${this.status.companies.map((c) => c.name).join(", ") || "none"}` : this.status.error ?? "Tally is not reachable");
      this.send({ t: "status", status: this.status });
      this.onChange();
    }
    return this.status;
  }

  private async companies() {
    const open = await this.tally.companies();
    // Read once per company: they hardly ever change, and Tally is somebody's working program.
    for (const c of open) {
      const key = c.guid || c.name;
      if (!this.details.has(key)) this.details.set(key, await this.tally.details(c.name).catch((e) => { log.warn(`Details of ${c.name} couldn't be read: ${String(e)}`); return {}; }));
    }
    return open.map((c) => ({ ...c, ...this.details.get(c.guid || c.name) }));
  }

  private send(msg: ClientMessage): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  private connect() {
    const { serverUrl, token, instanceId } = this.config.value;
    if (this.stopped) return;
    if (!serverUrl || !token) { this.link = { state: "unconfigured", detail: "Enter the web app address and token." }; return; }
    let url: string;
    try { url = socketUrl(serverUrl); } catch (e) { this.link = { state: "offline", detail: (e as Error).message }; return; }
    this.link = { state: "connecting", detail: url };
    const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` }, handshakeTimeout: 15_000, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: true });
    this.ws = ws;
    // Networks drop idle connections silently: without a ping for a minute, start over.
    const alive = () => { clearTimeout(this.watchdog); this.watchdog = setTimeout(() => ws.terminate(), SILENCE_LIMIT); };
    let reason = "";
    ws.on("open", () => { alive(); this.send({ t: "hello", protocol: PROTOCOL_VERSION, instanceId, version: VERSION, hostname: hostname(), features: ["pis"] }); });
    ws.on("ping", alive);
    ws.on("message", (raw) => { alive(); this.receive(raw.toString()); });
    ws.on("unexpected-response", (_req, res) => { reason = res.statusCode === 401 ? "The web app refused this token. Create a new one in Connectors." : `The web app answered ${res.statusCode}.`; ws.terminate(); });
    ws.on("error", (e: NodeJS.ErrnoException) => { reason ||= explain(e); });
    ws.on("close", (code) => {
      if (this.ws !== ws) return;
      clearTimeout(this.watchdog);
      if (code === CLOSE.IN_USE) reason = "Another computer is already connected with this token. Each computer needs its own.";
      if (code === CLOSE.UNAUTHORIZED) reason = "This connector was removed in the web app.";
      if (code === CLOSE.BAD_VERSION) reason = "This connector is out of date. Install the current version.";
      this.link = { state: "offline", detail: reason || "Connection lost. Trying again." };
      log.warn(this.link.detail, { code });
      if (this.stopped) return;
      const wait = Math.min(60_000, 1000 * 2 ** this.attempt++) * (0.7 + Math.random() * 0.6);
      this.retryTimer = setTimeout(() => this.connect(), wait);
    });
  }

  private receive(raw: string) {
    let json: unknown;
    try { json = JSON.parse(raw); } catch { return; }
    const parsed = serverMessageSchema.safeParse(json);
    if (!parsed.success) {
      const id = (json as { t?: string; id?: string }) ?? {};
      log.error("Message from the web app wasn't understood", { problem: parsed.error.issues[0]?.message });
      if (id.t === "job" && id.id) this.send({ t: "error", jobId: id.id, error: { code: "BAD_JOB", message: "The connector didn't understand this job. It may be out of date.", retryable: false } });
      return;
    }
    const msg = parsed.data;
    if (msg.t === "welcome") {
      this.attempt = 0;
      this.link = { state: "online", detail: msg.connectorName };
      log.info(`Connected to the web app as ${msg.connectorName}`);
      this.send({ t: "status", status: this.status });
      for (const m of this.journal.unsent()) this.send(m);
    } else if (msg.t === "ack") this.journal.acknowledge(msg.jobId);
    else if (msg.t === "pis") { this.pis.save(msg.list); this.onChange(); }
    else if (!this.running.has(msg.id)) {
      this.running.add(msg.id);
      this.queue = this.queue.then(() => this.run(msg.id, msg.job)).finally(() => this.running.delete(msg.id));
    }
  }

  private async run(id: string, job: Job) {
    log.info(`Job ${job.type} started`, { id });
    let reply: ClientMessage;
    try {
      reply = { t: "result", jobId: id, ok: true, result: await this.execute(job) };
      log.info(`Job ${job.type} done`, { id });
    } catch (e) {
      const error = e instanceof BridgeError ? e.toJSON() : { code: "INTERNAL", message: `The connector hit an unexpected problem: ${e instanceof Error ? e.message : String(e)}`, retryable: true };
      reply = { t: "error", jobId: id, error };
      log.error(`Job ${job.type} failed: ${error.message}`, { id, code: error.code });
    }
    // A voucher's outcome is kept until the web app confirms it has it. Master lists are simply read again.
    if (job.type === "post_voucher") this.journal.keepUnsent(id, reply);
    this.send(reply);
    this.onChange();
  }

  private async execute(job: Job): Promise<unknown> {
    switch (job.type) {
      case "sync_masters": return { masters: await readMasters(this.tally, job.payload.company) };
      case "create_master": return { master: await createMaster(this.tally, job.payload.company, job.payload.master) };
      case "post_voucher": return postVoucher(this.tally, this.journal, job.payload);
    }
  }
}
