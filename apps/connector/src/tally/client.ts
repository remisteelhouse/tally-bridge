import { isValidGstin, type JobError, type TallyCompany } from "@tally-bridge/shared";
import http from "node:http";
import { collectionRequest, deep, list, parseXml, text, unescape, type Node } from "./xml";

export class BridgeError extends Error {
  constructor(readonly code: string, message: string, readonly retryable = false, readonly detail?: Record<string, unknown>) { super(message); }
  toJSON(): JobError { return { code: this.code, message: this.message, retryable: this.retryable, ...(this.detail ? { detail: this.detail } : {}) }; }
}

export function decodeBody(buf: Buffer, contentType = ""): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString("utf16le");
  if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2, buf.length - (buf.length % 2))).swap16().toString("utf16le");
  if (/utf-16/i.test(contentType) && buf[0] !== 0x3c) return buf.toString("utf16le");
  if (buf.length > 1 && buf[1] === 0) return buf.toString("utf16le");
  return buf.toString("utf8").replace(/^\ufeff/, "");
}

/** Tally's own words, with what to do about them. */
const HINTS: [RegExp, string, string, boolean?][] = [
  [/could not set 'SVCurrentCompany'/i, "COMPANY_NOT_OPEN", "That company isn't open in Tally. Open it and try again.", true],
  [/educational|license/i, "TALLY_LICENSE", "Tally is running in Educational mode, which only accepts some dates. Check the TSS licence."],
  [/out of range|outside the period|beginning of books|before the date/i, "DATE_RANGE", "The voucher date is outside this company's books. Check the date and the financial year in Tally."],
  [/totals? do(es)? not match/i, "NOT_BALANCED", "Tally says debit and credit don't match."],
  [/does not exist|not found/i, "MASTER_MISSING", "Something this voucher uses isn't in Tally any more. Sync masters and choose again."],
  [/already exists|duplicate/i, "ALREADY_EXISTS", "Tally already has this number or name."],
  [/no accounting or inventory entries|no entries/i, "NO_ENTRIES", "Tally found no usable entries in the voucher. The voucher type may not allow item invoices."],
];

export type ImportResult = { created: number; altered: number; combined: number; errors: number; exceptions: number; lastVoucherId: string; lineErrors: string[]; recognised: boolean };

export function parseImport(xml: string): ImportResult {
  const root = parseXml(xml);
  const num = (t: string): number | null => { const v = deep(root, t)[0]; return v !== undefined && /^\d+$/.test(v) ? Number(v) : null; };
  const lineErrors = deep(root, "LINEERROR");
  const created = num("CREATED"), errors = num("ERRORS");
  const last = deep(root, "LASTVCHID")[0] ?? "";
  return { created: created ?? 0, altered: num("ALTERED") ?? 0, combined: num("COMBINED") ?? 0, errors: Math.max(errors ?? 0, lineErrors.length), exceptions: num("EXCEPTIONS") ?? 0,
    lastVoucherId: last === "0" ? "" : last, lineErrors, recognised: created !== null || errors !== null || lineErrors.length > 0 };
}
export function refusal(r: ImportResult): BridgeError {
  const said = r.lineErrors.join("; ");
  if (!said) return new BridgeError("REFUSED", "Tally refused this without giving a reason. The file Tally.imp in the Tally folder on that computer has the details.");
  const hint = HINTS.find(([re]) => re.test(said));
  return hint ? new BridgeError(hint[1], `${hint[2]} (Tally said: ${said})`, hint[3] ?? false) : new BridgeError("REFUSED", `Tally said: ${said}`);
}

export class TallyClient {
  private tail: Promise<unknown> = Promise.resolve();
  pending = 0;
  constructor(private target: () => { host: string; port: number }) {}

  /** Tally answers one request at a time, so everything goes through one queue. */
  send(xml: string, timeoutMs: number): Promise<string> {
    this.pending++;
    const run = this.tail.then(() => this.request(xml, timeoutMs)).finally(() => { this.pending--; });
    this.tail = run.catch(() => undefined);
    return run;
  }

  private request(xml: string, timeoutMs: number): Promise<string> {
    const { host, port } = this.target();
    const body = Buffer.from(xml, "utf16le");
    return new Promise((resolve, reject) => {
      let sent = false;
      const fail = (e: BridgeError) => { clearTimeout(timer); req.destroy(); reject(e); };
      // `sent` separates "Tally never got it" from "Tally got it and we don't know what it did".
      const lost = (why: string) => sent
        ? new BridgeError("NO_ANSWER", `Tally received the request but ${why}.`, true)
        : new BridgeError("TALLY_OFFLINE", `Can't reach Tally at ${host}:${port}. Check that TallyPrime is open and its HTTP port is enabled.`, true);
      const timer = setTimeout(() => fail(lost("didn't answer in time. A message may be waiting on the Tally screen")), timeoutMs);
      const req = http.request({ host, port, method: "POST", agent: false, headers: { "Content-Type": "text/xml;charset=utf-16", "Content-Length": body.length } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("aborted", () => fail(lost("the answer was cut short")));
        res.on("error", () => fail(lost("the answer was cut short")));
        res.on("end", () => {
          clearTimeout(timer);
          const answer = decodeBody(Buffer.concat(chunks), res.headers["content-type"]).trim();
          if (!/<\/(ENVELOPE|RESPONSE)>\s*$/i.test(answer)) return reject(new BridgeError("NO_ANSWER", `Tally's answer was incomplete: ${answer.slice(0, 120) || "(empty)"}`, true));
          resolve(answer);
        });
      });
      req.on("socket", (s) => s.once("connect", () => { sent = true; }));
      req.on("error", () => fail(lost("the connection dropped")));
      req.end(body);
    });
  }

  async collection(spec: Parameters<typeof collectionRequest>[0], element: string, timeoutMs = 120_000): Promise<Node[]> {
    const xml = await this.send(collectionRequest(spec), timeoutMs);
    const root = parseXml(xml);
    const problems = deep(root, "LINEERROR");
    if (problems.length) throw refusal({ created: 0, altered: 0, combined: 0, errors: problems.length, exceptions: 0, lastVoucherId: "", lineErrors: problems, recognised: true });
    const body = (root.ENVELOPE as Node | undefined)?.BODY as Node | undefined;
    const collection = ((body?.DATA as Node | undefined)?.COLLECTION ?? undefined) as Node | undefined;
    return collection && typeof collection === "object" ? list(collection[element]) : [];
  }

  async companies(timeoutMs = 10_000): Promise<TallyCompany[]> {
    const rows = await this.collection({ id: "Companies", type: "Company", fetch: ["Name", "Guid"] }, "COMPANY", timeoutMs);
    return rows.map((r) => ({ name: nameOf(r), guid: text(r.GUID) })).filter((c) => c.name);
  }

  /** GSTIN and state of one open company. Best effort: older Tally versions keep them elsewhere, and people can type them. */
  async details(company: string): Promise<{ gstin?: string; state?: string }> {
    const quiet = (p: Promise<Node[]>) => p.catch((e) => { if (e instanceof BridgeError && !e.retryable) return []; throw e; });
    const own = (await quiet(this.collection({ id: "CompanyDetails", type: "Company", fetch: ["Name", "StateName", "GSTIN"], company }, "COMPANY", 15_000))).filter((r) => nameOf(r) === company);
    // TallyPrime 3 and later keep GST registrations as tax units.
    const units = await quiet(this.collection({ id: "GSTRegistrations", type: "TaxUnit", fetch: ["Name", "StateName", "GSTRegNumber"], company }, "TAXUNIT", 15_000));
    const gstins = new Set([...deep(own, "GSTIN"), ...deep(units, "GSTREGNUMBER"), ...deep(units, "GSTIN")].map((g) => g.toUpperCase()).filter(isValidGstin));
    const state = deep(own, "STATENAME")[0] ?? (units.length === 1 ? deep(units, "STATENAME")[0] : undefined);
    // A company registered in several states has no single answer.
    return { ...(gstins.size === 1 ? { gstin: [...gstins][0]! } : {}), ...(state ? { state } : {}) };
  }

  /** Makes sure the right company is open: importing into the wrong one would be far worse than failing. */
  async requireCompany(want: { name: string; guid?: string | undefined }): Promise<string> {
    const open = await this.companies(30_000);
    const byGuid = want.guid ? open.find((c) => c.guid === want.guid) : undefined;
    const byName = open.find((c) => c.name === want.name);
    if (byGuid) return byGuid.name;
    if (byName && want.guid && byName.guid && byName.guid !== want.guid)
      throw new BridgeError("COMPANY_CHANGED", `“${want.name}” in Tally is not the company this was linked to (it may have been split or restored). Link it again in Companies.`);
    if (byName) return byName.name;
    throw new BridgeError("COMPANY_NOT_OPEN", `“${want.name}” isn't open in Tally. Open it and try again.${open.length ? ` Open now: ${open.map((c) => c.name).join(", ")}.` : ""}`, true);
  }
}
export const nameOf = (n: Node): string => (typeof n["@NAME"] === "string" ? unescape(n["@NAME"]).trim() : "") || text(n.NAME) || deep(n, "NAME")[0] || "";
