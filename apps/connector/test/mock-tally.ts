import { randomUUID } from "node:crypto";
import http from "node:http";
import { deep, esc, list, parseXml, text, type Node } from "../src/tally/xml";

/**
 * A stand-in for TallyPrime's HTTP port, for tests and for trying the app without Tally. It keeps the behaviours that
 * matter: one company per request, missing masters refused, unbalanced vouchers refused, same REMOTEID overwrites.
 */
type Voucher = { guid: string; id: number; date: string; number: string; type: string; ref: string; party: string; amount: string; alt: string; optional: boolean; xml: Node };
type M = { name: string; parent?: string; [k: string]: string | undefined };
type Company = { guid: string; gstin: string; state: string; groups: M[]; ledgers: M[]; stockGroups: M[]; items: M[]; units: M[]; godowns: M[]; types: M[]; vouchers: Voucher[] };
type Fault = "none" | "drop-after-save" | "drop-before-save" | "silent-refusal";

function books(prefix: string, gstin: string, state: string): Company {
  const names = (xs: string[], parent = "") => xs.map((name) => ({ name, parent }));
  return {
    guid: `${prefix}-company-guid`, gstin, state,
    groups: [...names(["Sundry Debtors"], "Current Assets"), ...names(["Current Assets", "Sales Accounts", "Indirect Expenses", "Indirect Incomes"], "&#4; Primary"), ...names(["Duties & Taxes"], "Current Liabilities"), { name: "Steel Customers", parent: "Sundry Debtors" }],
    ledgers: [
      { name: "Sales GST Interstate", parent: "Sales Accounts" }, { name: "Sales GST Local", parent: "Sales Accounts" },
      { name: "IGST Output", parent: "Duties & Taxes", GSTDUTYHEAD: "IGST" }, { name: "CGST Output", parent: "Duties & Taxes", GSTDUTYHEAD: "CGST" }, { name: "SGST Output", parent: "Duties & Taxes", GSTDUTYHEAD: "SGST/UTGST" },
      { name: "Round Off", parent: "Indirect Expenses" }, { name: "Loading Charges", parent: "Indirect Incomes" }, { name: "Freight Outward", parent: "Indirect Incomes" },
      { name: "Shree Engineering & Co", parent: "Steel Customers", GSTIN: "27AAPFU0939F1ZV", ISBILLWISEON: "Yes" },
    ],
    stockGroups: names(["Pipes", "Plates & Sheets"]),
    items: [
      { name: "MS Square Pipe 125x125x4mm", parent: "Pipes", BASEUNITS: "Kgs", HSNCODE: "73066100" }, { name: "MS Square Pipe 125x125x5mm", parent: "Pipes", BASEUNITS: "Kgs", HSNCODE: "73066100" },
      { name: "MS Square Pipe 100x100x3mm", parent: "Pipes", BASEUNITS: "Kgs", HSNCODE: "73066100" }, { name: "MS Pipe 4\" NB", parent: "Pipes", BASEUNITS: "Mtr", HSNCODE: "7304" },
      { name: "MS Plate", parent: "Plates & Sheets", BASEUNITS: "Kgs", HSNCODE: "7208" }, { name: "SS Plate", parent: "Plates & Sheets", BASEUNITS: "Kgs", HSNCODE: "7219" }, { name: "MS Sheet", parent: "Plates & Sheets", BASEUNITS: "Kgs", HSNCODE: "7208" },
    ],
    units: [{ name: "Kgs", DECIMALPLACES: "3" }, { name: "Mtr", DECIMALPLACES: "2" }, { name: "Nos", DECIMALPLACES: "0" }],
    godowns: names(["Main Location"]),
    types: [{ name: "Sales", parent: "Sales" }, { name: "Sales Order", parent: "Sales Order" }, { name: "GST Sales", parent: "Sales" }, { name: "Purchase", parent: "Purchase" }],
    vouchers: [],
  };
}

export class MockTally {
  companies = new Map<string, Company>([["Raymond Steel Centre", books("raymond", "24ABCDE1234F1Z6", "Gujarat")], ["Remi Steel", books("remi", "", "Maharashtra")]]);
  fault: Fault = "none";
  imports: string[] = [];
  private seq = 100;
  private server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const xml = Buffer.concat(chunks).toString("utf16le");
      const answer = this.handle(xml);
      if (answer === null) return void req.socket.destroy();
      res.setHeader("Content-Type", "text/xml;charset=utf-16");
      res.end(Buffer.from(answer, "utf16le"));
    });
  });
  listen(port = 0): Promise<number> { return new Promise((r) => this.server.listen(port, "127.0.0.1", () => r((this.server.address() as { port: number }).port))); }
  close() { this.server.closeAllConnections(); return new Promise((r) => this.server.close(r)); }
  company(name = "Raymond Steel Centre") { return this.companies.get(name)!; }

  private handle(xml: string): string | null {
    const root = parseXml(xml).ENVELOPE as Node;
    const header = root.HEADER as Node;
    const wanted = deep(root, "SVCURRENTCOMPANY")[0];
    const company = wanted ? this.companies.get(wanted) : undefined;
    if (wanted && !company) return `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>0</STATUS></HEADER><BODY><DATA><LINEERROR>Could not set &apos;SVCurrentCompany&apos; to &apos;${esc(wanted)}&apos;</LINEERROR></DATA></BODY></ENVELOPE>`;
    return text(header.TALLYREQUEST) === "Import" ? this.import(root, company!, xml) : this.export(root, company);
  }

  private export(root: Node, c?: Company): string {
    const type = deep(root, "TYPE").at(-1)!.toUpperCase();
    const wrap = (rows: string) => `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DESC></DESC><DATA><COLLECTION>${rows}</COLLECTION></DATA></BODY></ENVELOPE>`;
    if (type === "COMPANY") return wrap([...this.companies].map(([n, x]) => `<COMPANY NAME="${esc(n)}"><GUID TYPE="String">${x.guid}</GUID>${deep(root, "FETCH")[0]?.includes("StateName") ? `<STATENAME>${x.state}</STATENAME>` : ""}</COMPANY>`).join(""));
    if (type === "TAXUNIT") return wrap(c!.gstin ? `<TAXUNIT NAME="${c!.state} Registration"><GSTREGNUMBER>${c!.gstin}</GSTREGNUMBER></TAXUNIT>` : "");
    if (type === "VOUCHER") {
      const filter = deep(root, "SYSTEM")[0] ?? "";
      const ref = filter.match(/\$Reference:"(.*)"/)?.[1], id = filter.match(/\$MasterId = (\d+)/)?.[1];
      return wrap(c!.vouchers.filter((v) => (ref ? v.ref === ref : id ? String(v.id) === id : true)).map((v) =>
        `<VOUCHER VCHTYPE="${esc(v.type)}"><GUID TYPE="String">${v.guid}</GUID><MASTERID TYPE="Number"> ${v.id}</MASTERID><DATE TYPE="Date">${v.date}</DATE><VOUCHERNUMBER>${v.number}</VOUCHERNUMBER><VOUCHERTYPENAME>${esc(v.type)}</VOUCHERTYPENAME><REFERENCE>${esc(v.ref)}</REFERENCE><PARTYLEDGERNAME>${esc(v.party)}</PARTYLEDGERNAME><AMOUNT TYPE="Amount">${v.amount}</AMOUNT><ISCANCELLED>No</ISCANCELLED></VOUCHER>`).join(""));
    }
    const lists: Record<string, M[]> = { GROUP: c!.groups, LEDGER: c!.ledgers, STOCKGROUP: c!.stockGroups, STOCKITEM: c!.items, UNIT: c!.units, GODOWN: c!.godowns, VOUCHERTYPE: c!.types };
    return wrap((lists[type] ?? []).map((m) => {
      const { name, parent = "", GSTIN, HSNCODE, ...rest } = m;
      return `<${type} NAME="${esc(name)}"><GUID TYPE="String">${c!.guid}-${type}-${esc(name)}</GUID><PARENT TYPE="String">${parent.startsWith("&#4;") ? parent : esc(parent)}</PARENT>${Object.entries(rest).map(([k, v]) => `<${k}>${esc(v!)}</${k}>`).join("")}` +
        `${GSTIN ? `<LEDGSTREGDETAILS.LIST><GSTIN>${GSTIN}</GSTIN></LEDGSTREGDETAILS.LIST>` : ""}${HSNCODE ? `<HSNDETAILS.LIST><HSNCODE>${HSNCODE}</HSNCODE></HSNDETAILS.LIST>` : ""}</${type}>`;
    }).join(""));
  }

  private reply(created: number, altered: number, errors: string[], id = 0) {
    return `<RESPONSE>${errors.map((e) => `<LINEERROR>${esc(e)}</LINEERROR>`).join("")}<CREATED>${created}</CREATED><ALTERED>${altered}</ALTERED><DELETED>0</DELETED><LASTVCHID>${id}</LASTVCHID><LASTMID>0</LASTMID><COMBINED>0</COMBINED><IGNORED>0</IGNORED><ERRORS>${errors.length}</ERRORS><CANCELLED>0</CANCELLED></RESPONSE>`;
  }

  private import(root: Node, c: Company, xml: string): string | null {
    this.imports.push(xml);
    if (this.fault === "drop-before-save") { this.fault = "none"; return null; }
    if (this.fault === "silent-refusal") { this.fault = "none"; return "<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><ERRORS>1</ERRORS></RESPONSE>"; }
    const msg = ((root.BODY as Node).DATA as Node).TALLYMESSAGE as Node;
    for (const [element, bucket] of [["LEDGER", c.ledgers], ["STOCKITEM", c.items]] as const) {
      const m = list(msg[element])[0];
      if (!m) continue;
      const parent = text(m.PARENT);
      const parents = element === "LEDGER" ? c.groups : c.stockGroups;
      if (parent && !parents.some((g) => g.name === parent)) return this.reply(0, 0, [`Group '${parent}' does not exist!`]);
      const unit = text(m.BASEUNITS);
      if (unit && !c.units.some((u) => u.name === unit)) return this.reply(0, 0, [`Unit '${unit}' does not exist!`]);
      bucket.push({ name: deep(m, "NAME")[0]!, parent, ...(unit ? { BASEUNITS: unit } : {}), ...(deep(m, "HSNCODE")[0] ? { HSNCODE: deep(m, "HSNCODE")[0] } : {}), ...(deep(m, "GSTIN")[0] ? { GSTIN: deep(m, "GSTIN")[0] } : {}), ISBILLWISEON: text(m.ISBILLWISEON) || "No" });
      return this.reply(1, 0, []);
    }
    const v = list(msg.VOUCHER)[0]!;
    const errors: string[] = [];
    for (const n of deep(v, "LEDGERNAME")) if (!c.ledgers.some((l) => l.name === n)) errors.push(`Ledger '${n}' does not exist!`);
    for (const n of deep(v, "STOCKITEMNAME")) if (!c.items.some((l) => l.name === n)) errors.push(`Stock Item '${n}' does not exist!`);
    const cents = (s: string) => Math.round(Number(s) * 100);
    const total = [...list(v["LEDGERENTRIES.LIST"]), ...list(v["ALLINVENTORYENTRIES.LIST"])].reduce((a, n) => a + cents(text(n.AMOUNT)), 0);
    if (total !== 0) errors.push("Voucher totals do not match! Dr/Cr differ.");
    if (errors.length) return this.reply(0, 0, errors);
    const remote = String(v["@REMOTEID"]);
    const old = c.vouchers.find((x) => x.alt === remote);
    const id = old?.id ?? ++this.seq;
    const saved: Voucher = { guid: old?.guid ?? randomUUID(), id, date: text(v.DATE), number: text(v.VOUCHERNUMBER) || String(c.vouchers.length + 1), type: text(v.VOUCHERTYPENAME), ref: text(v.REFERENCE), party: text(v.PARTYLEDGERNAME), amount: text(list(v["LEDGERENTRIES.LIST"])[0]!.AMOUNT), alt: remote, optional: text(v.ISOPTIONAL) === "Yes", xml: v };
    if (old) Object.assign(old, saved); else c.vouchers.push(saved);
    if (this.fault === "drop-after-save") { this.fault = "none"; return null; }
    return this.reply(old ? 0 : 1, old ? 1 : 0, [], id);
  }
}

if (process.argv[1]?.endsWith("mock-tally.ts")) {
  const port = await new MockTally().listen(Number(process.env.PORT ?? 9000));
  console.log(`Mock Tally on port ${port}, with companies Raymond Steel Centre and Remi Steel. Data is lost when it stops.`);
}
