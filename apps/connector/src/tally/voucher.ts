import { dec, financialYear, money, type VoucherPayload, type VoucherResult } from "@tally-bridge/shared";
import type { Journal } from "../journal";
import { log } from "../log";
import { BridgeError, parseImport, refusal, type TallyClient } from "./client";
import { compactDate, esc, importRequest, isoDate, tag, text } from "./xml";

const VIEW = "Invoice Voucher View";

export function voucherXml(v: VoucherPayload): string {
  const order = v.voucherKind === "sales_order";
  // Tally's sign: credits are positive, debits negative.
  const entry = (ledger: string, amount: string, extra = "") => {
    const debit = dec(amount).isNeg();
    return `<LEDGERENTRIES.LIST>${tag("LEDGERNAME", ledger)}${tag("ISDEEMEDPOSITIVE", debit)}${extra ? "<ISPARTYLEDGER>Yes</ISPARTYLEDGER>" : ""}${tag("AMOUNT", money(amount))}${extra === "party" ? "" : extra}</LEDGERENTRIES.LIST>`;
  };
  const receivable = money(dec(v.total).neg());
  const bill = v.party.billWise && !order
    ? `<BILLALLOCATIONS.LIST>${tag("NAME", v.reference)}<BILLTYPE>New Ref</BILLTYPE>${tag("AMOUNT", receivable)}</BILLALLOCATIONS.LIST>` : "party";
  const items = v.items.map((i) => {
    const qty = ` ${i.qty} ${i.unit}`;
    const quantities = `<ACTUALQTY>${esc(qty)}</ACTUALQTY><BILLEDQTY>${esc(qty)}</BILLEDQTY>`;
    const batch = i.godown || order
      ? `<BATCHALLOCATIONS.LIST>${tag("GODOWNNAME", i.godown ?? "Main Location")}<BATCHNAME>Primary Batch</BATCHNAME>${order ? tag("ORDERNO", v.reference) : ""}${tag("AMOUNT", i.amount)}${quantities}${order ? tag("ORDERDUEDATE", compactDate(v.date)) : ""}</BATCHALLOCATIONS.LIST>` : "";
    return `<ALLINVENTORYENTRIES.LIST>${i.description ? `<BASICUSERDESCRIPTION.LIST TYPE="String">${tag("BASICUSERDESCRIPTION", i.description)}</BASICUSERDESCRIPTION.LIST>` : ""}` +
      `${tag("STOCKITEMNAME", i.stockItem)}<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>${tag("RATE", `${i.rate}/${i.unit}`)}${tag("AMOUNT", i.amount)}${quantities}${batch}` +
      `<ACCOUNTINGALLOCATIONS.LIST>${tag("LEDGERNAME", i.salesLedger)}<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>${tag("AMOUNT", i.amount)}</ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>`;
  }).join("");
  const address = (list: string, item: string) => (v.party.address.length ? `<${list}.LIST TYPE="String">${v.party.address.map((a) => tag(item, a)).join("")}</${list}.LIST>` : "");
  return `<VOUCHER REMOTEID="${esc(v.key)}" VCHTYPE="${esc(v.voucherType)}" ACTION="Create" OBJVIEW="${VIEW}">` +
    address("ADDRESS", "ADDRESS") + address("BASICBUYERADDRESS", "BASICBUYERADDRESS") +
    tag("DATE", compactDate(v.date)) + tag("EFFECTIVEDATE", compactDate(v.date)) + tag("VOUCHERTYPENAME", v.voucherType) +
    tag("VOUCHERNUMBER", v.voucherNumber) + tag("REFERENCE", v.reference) + tag("REFERENCEDATE", compactDate(v.referenceDate)) + tag("NARRATION", v.narration) +
    tag("PARTYNAME", v.party.ledger) + tag("PARTYLEDGERNAME", v.party.ledger) + tag("PARTYMAILINGNAME", v.party.mailingName) + tag("BASICBUYERNAME", v.party.mailingName) + tag("BASICBASEPARTYNAME", v.party.ledger) +
    tag("PARTYGSTIN", v.party.gstin) + tag("GSTREGISTRATIONTYPE", v.party.gstin ? "Regular" : "Unregistered/Consumer") + tag("COUNTRYOFRESIDENCE", "India") + tag("STATENAME", v.party.state) + tag("PLACEOFSUPPLY", v.placeOfSupply) +
    tag("REMOTEALTGUID", v.key) + tag("PERSISTEDVIEW", VIEW) + "<VCHENTRYMODE>Item Invoice</VCHENTRYMODE><ISINVOICE>Yes</ISINVOICE>" + tag("ISOPTIONAL", v.optional) +
    entry(v.party.ledger, receivable, bill) + items + v.ledgers.map((l) => entry(l.ledger, l.amount)).join("") + "</VOUCHER>";
}

export type Found = { guid: string; masterId: string; number: string; date: string; type: string; party: string; reference: string; amount: string; altGuid: string; cancelled: boolean };

async function find(client: TallyClient, company: string, date: string, filter: string): Promise<Found[]> {
  const fy = financialYear(date);
  const rows = await client.collection({ id: "Vouchers", type: "Voucher", company, filter, from: fy.from, to: fy.to,
    fetch: ["Guid", "MasterId", "Date", "VoucherNumber", "VoucherTypeName", "Reference", "PartyLedgerName", "Amount", "RemoteAltGuid", "IsCancelled"] }, "VOUCHER", 120_000);
  return rows.map((r) => ({ guid: text(r.GUID), masterId: text(r.MASTERID), number: text(r.VOUCHERNUMBER), date: isoDate(text(r.DATE)), type: text(r.VOUCHERTYPENAME), party: text(r.PARTYLEDGERNAME),
    reference: text(r.REFERENCE), amount: text(r.AMOUNT).replace(/,/g, ""), altGuid: text(r.REMOTEALTGUID), cancelled: text(r.ISCANCELLED).toLowerCase() === "yes" }));
}
const sameAmount = (f: Found, v: VoucherPayload) => dec(f.amount).abs().eq(dec(v.total));

/** Vouchers of this type already carrying this PI number, checked again here in case Tally ignored the filter. */
async function withReference(client: TallyClient, company: string, v: VoucherPayload): Promise<Found[]> {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  return (await find(client, company, v.date, `$$IsEqual:$Reference:"${v.reference}"`)).filter((f) => !f.cancelled && same(f.reference, v.reference) && same(f.type, v.voucherType));
}

const asResult = (f: Found, v: VoucherPayload, recovered: boolean): VoucherResult => ({
  guid: f.guid, masterId: f.masterId, voucherNumber: f.number, date: f.date, verified: true, recovered, optional: v.optional,
  warnings: [
    ...(sameAmount(f, v) ? [] : [`The total in Tally is ${money(dec(f.amount).abs())}, not ${money(v.total)}. Open the voucher and check it.`]),
    ...(f.party === v.party.ledger ? [] : [`The party in Tally is “${f.party}”, not “${v.party.ledger}”.`]),
  ],
});

/**
 * Creates the voucher exactly once, whatever fails around it:
 *   look for it → write "started" to disk → send → read it back.
 * When Tally doesn't answer, we look again before saying anything about the outcome.
 */
export async function postVoucher(client: TallyClient, journal: Journal, v: VoucherPayload): Promise<VoucherResult> {
  const earlier = journal.posting(v.key);
  if (earlier?.done) return { ...earlier.done, recovered: true };

  const company = await client.requireCompany(v.company);
  const ours = (f: Found, known: string[]) => f.altGuid === v.key || (!known.includes(f.guid) && sameAmount(f, v));
  const done = (r: VoucherResult) => { journal.finish(v.key, r); return r; };

  const before = await withReference(client, company, v);
  const mine = before.find((f) => f.altGuid === v.key) ?? (earlier ? before.find((f) => ours(f, earlier.preexisting)) : undefined);
  if (mine) return done(asResult(mine, v, true));
  if (before.length && !v.allowDuplicate) {
    const f = before[0]!;
    throw new BridgeError("DUPLICATE", `Tally already has ${f.type} ${f.number ? `no. ${f.number} ` : ""}dated ${f.date} for ${f.party} with reference ${v.reference}.`, false, { voucher: f });
  }

  const known = before.map((f) => f.guid);
  journal.start(v.key, known);
  let answer: string;
  try {
    answer = await client.send(importRequest("Vouchers", company, voucherXml(v)), 120_000);
  } catch (e) {
    if (!(e instanceof BridgeError) || e.code !== "NO_ANSWER") { journal.clear(v.key); throw e; }
    log.warn("No answer after sending voucher; looking for it", { key: v.key });
    let after: Found[];
    try { after = await withReference(client, company, v); }
    catch { throw new BridgeError("UNCERTAIN", "Tally stopped answering while the voucher was being saved, so we can't tell if it was created. Check Tally for a message on screen, then post again: it will look for the voucher first.", true); }
    const made = after.find((f) => ours(f, known));
    if (made) return done(asResult(made, v, true));
    throw e;
  }

  const r = parseImport(answer);
  if (!r.recognised) throw new BridgeError("UNCERTAIN", `Tally's answer wasn't understood: ${answer.slice(0, 200)}. Post again: it will look for the voucher first.`, true);
  if (r.errors || r.exceptions || !(r.created || r.altered)) { journal.clear(v.key); throw refusal(r); }

  // Saved. From here on nothing may turn this into a failure.
  let made: Found | undefined;
  try {
    if (/^\d+$/.test(r.lastVoucherId)) made = (await find(client, company, v.date, `$MasterId = ${r.lastVoucherId}`)).find((f) => f.masterId === r.lastVoucherId);
    made ??= (await withReference(client, company, v)).find((f) => ours(f, known));
  } catch (e) { log.warn("Voucher saved but couldn't be read back", { key: v.key, error: String(e) }); }
  return done(made ? asResult(made, v, false) : { guid: "", masterId: r.lastVoucherId, voucherNumber: "", date: v.date, verified: false, recovered: false, optional: v.optional,
    warnings: ["Tally accepted the voucher, but it couldn't be read back. Check it in Tally."] });
}
