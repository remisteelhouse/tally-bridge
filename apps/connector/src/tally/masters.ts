import { financialYear, todayIST, type CreateMaster, type Master } from "@tally-bridge/shared";
import { BridgeError, nameOf, parseImport, refusal, type TallyClient } from "./client";
import { compactDate, deep, esc, importRequest, tag, text, type Node } from "./xml";

const guidOf = (kind: string, n: Node, name: string) => text(n.GUID) || `name:${kind}:${name}`;
const clean = (s: string) => (s === "Primary" ? "" : s);
const put = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== "")) as T;

function ancestorsOf(parent: string, parents: Map<string, string>): string[] {
  const out: string[] = [];
  for (let p = parent; p && !out.includes(p) && out.length < 30; p = parents.get(p.toLowerCase()) ?? "") out.push(p);
  return out;
}
const last = (a: string[]) => a[a.length - 1];

export async function readMasters(client: TallyClient, companyRef: { name: string; guid?: string | undefined }): Promise<Master[]> {
  const company = await client.requireCompany(companyRef);
  const get = (id: string, type: string, element: string, fetch: string[]) => client.collection({ id, type, fetch, company }, element, 300_000);
  // One after another: Tally freezes for its user while it answers.
  const groups = await get("Groups", "Group", "GROUP", ["Name", "Parent", "Guid"]);
  const ledgers = await get("Ledgers", "Ledger", "LEDGER", ["Name", "Parent", "Guid", "PartyGSTIN", "LedStateName", "GSTDutyHead", "IsBillWiseOn", "LedGSTRegDetails.List", "LedMailingDetails.List"]);
  const stockGroups = await get("StockGroups", "StockGroup", "STOCKGROUP", ["Name", "Parent", "Guid"]);
  const items = await get("StockItems", "StockItem", "STOCKITEM", ["Name", "Parent", "Guid", "BaseUnits", "HSNDetails.List", "GSTDetails.List"]);
  const units = await get("Units", "Unit", "UNIT", ["Name", "Guid", "DecimalPlaces"]);
  const godowns = await get("Godowns", "Godown", "GODOWN", ["Name", "Parent", "Guid"]);
  const types = await get("VoucherTypes", "VoucherType", "VOUCHERTYPE", ["Name", "Parent", "Guid"]);

  const tree = (rows: Node[]) => new Map(rows.map((r) => [nameOf(r).toLowerCase(), clean(text(r.PARENT))]));
  const groupTree = tree(groups), typeTree = tree(types);
  const out: Master[] = [];
  const push = (kind: Master["kind"], rows: Node[], extra: (r: Node, parent: string) => Partial<Master> = () => ({})) => {
    for (const r of rows) {
      const name = nameOf(r);
      if (!name) continue;
      const parent = clean(text(r.PARENT));
      out.push(put({ kind, guid: guidOf(kind, r, name), name, parent, ...extra(r, parent) }) as Master);
    }
  };
  push("group", groups, (_, p) => ({ ancestors: ancestorsOf(p, groupTree) }));
  push("ledger", ledgers, (r, p) => ({
    gstin: last(deep(r, "GSTIN")) || text(r.PARTYGSTIN), state: last(deep(r["LEDMAILINGDETAILS.LIST"], "STATE")) || text(r.LEDSTATENAME),
    dutyHead: text(r.GSTDUTYHEAD), billWise: text(r.ISBILLWISEON).toLowerCase() === "yes", ancestors: ancestorsOf(p, groupTree),
  }));
  push("stock_group", stockGroups);
  push("stock_item", items, (r) => {
    const unit = text(r.BASEUNITS);
    return { unit: /not applicable/i.test(unit) ? "" : unit, hsn: last(deep(r, "HSNCODE")) };
  });
  push("unit", units, (r) => ({ decimals: Number(text(r.DECIMALPLACES)) || 0 }));
  push("godown", godowns);
  push("voucher_type", types, (_, p) => ({ ancestors: ancestorsOf(p, typeTree) }));
  // Names are unique within a kind in Tally; a repeated GUID would break the lookup.
  return [...new Map(out.map((m) => [`${m.kind}:${m.guid}`, m])).values()];
}

const MARK = "&#4; ";
export function masterXml(m: CreateMaster): string {
  const from = tag("APPLICABLEFROM", compactDate(m.applicableFrom));
  const name = `<NAME.LIST TYPE="String"><NAME>${esc(m.name)}</NAME></NAME.LIST>`;
  if (m.kind === "ledger") {
    const p = m.party;
    return `<LEDGER NAME="${esc(m.name)}" ACTION="Create">${name}${tag("PARENT", m.parent)}` + (p
      ? `<ISBILLWISEON>Yes</ISBILLWISEON><AFFECTSSTOCK>No</AFFECTSSTOCK><COUNTRYOFRESIDENCE>India</COUNTRYOFRESIDENCE>${tag("LEDSTATENAME", p.state)}` +
        `<LEDGSTREGDETAILS.LIST>${from}<GSTREGISTRATIONTYPE>${p.gstin ? "Regular" : "Unregistered/Consumer"}</GSTREGISTRATIONTYPE>${tag("PLACEOFSUPPLY", p.state)}${tag("GSTIN", p.gstin)}</LEDGSTREGDETAILS.LIST>` +
        `<LEDMAILINGDETAILS.LIST>${p.address.length ? `<ADDRESS.LIST TYPE="String">${p.address.map((a) => tag("ADDRESS", a)).join("")}</ADDRESS.LIST>` : ""}${from}${tag("MAILINGNAME", m.name)}${tag("STATE", p.state)}<COUNTRY>India</COUNTRY></LEDMAILINGDETAILS.LIST>`
      : "") + "</LEDGER>";
  }
  const rate = (head: string, v: number) => `<RATEDETAILS.LIST><GSTRATEDUTYHEAD>${head}</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE>${v}</GSTRATE></RATEDETAILS.LIST>`;
  const gst = m.gstRate === null ? "" :
    `<GSTDETAILS.LIST>${from}<TAXABILITY>Taxable</TAXABILITY><SRCOFGSTDETAILS>Specify Details Here</SRCOFGSTDETAILS><STATEWISEDETAILS.LIST><STATENAME>${MARK}Any</STATENAME>` +
    `${rate("Central Tax", Number(m.gstRate) / 2)}${rate("State Tax", Number(m.gstRate) / 2)}${rate("Integrated Tax", Number(m.gstRate))}</STATEWISEDETAILS.LIST></GSTDETAILS.LIST>`;
  const hsn = m.hsn ? `<HSNDETAILS.LIST>${from}${tag("HSNCODE", m.hsn)}<SRCOFHSNDETAILS>Specify Details Here</SRCOFHSNDETAILS></HSNDETAILS.LIST>` : "";
  return `<STOCKITEM NAME="${esc(m.name)}" ACTION="Create">${name}${tag("PARENT", m.parent)}${tag("BASEUNITS", m.unit)}` +
    `<GSTAPPLICABLE>${MARK}Applicable</GSTAPPLICABLE><GSTTYPEOFSUPPLY>Goods</GSTTYPEOFSUPPLY>${gst}${hsn}</STOCKITEM>`;
}

export async function createMaster(client: TallyClient, companyRef: { name: string; guid?: string | undefined }, m: CreateMaster): Promise<Master> {
  const find = async () => (await readMasters(client, companyRef)).find((x) => x.kind === m.kind && x.name.toLowerCase() === m.name.toLowerCase());
  // ACTION="Create" on an existing name would overwrite that master in Tally, so look first.
  const existing = await find();
  if (existing) return existing;
  const company = await client.requireCompany(companyRef);
  const applicableFrom = m.applicableFrom || financialYear(todayIST()).from;
  let failed: unknown;
  try {
    const r = parseImport(await client.send(importRequest("All Masters", company, masterXml({ ...m, applicableFrom })), 60_000));
    if (!r.recognised || r.errors || r.exceptions || !(r.created || r.altered || r.combined)) throw refusal(r);
  } catch (e) {
    if (!(e instanceof BridgeError) || e.code !== "NO_ANSWER") throw e;
    failed = e;
  }
  const made = await find();
  if (!made) throw failed ?? new BridgeError("NOT_CREATED", `Tally accepted “${m.name}”, but it isn't in the list afterwards. Check it in Tally.`);
  return made;
}
