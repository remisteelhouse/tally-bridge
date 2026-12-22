import { z } from "zod";
import { dec, money, sum } from "./money";
import { isDecimal } from "./money";
import { isIsoDate, stateName } from "./gst";
import type { InvoiceData, Issue } from "./invoice";
import { voucherKindOf, type Master } from "./masters";
import { unitFactor } from "./units";

const decimalString = z.string().refine(isDecimal);

/** Everything the connector needs to write one voucher. Names are Tally's own, resolved from GUIDs just before sending. */
export const voucherPayloadSchema = z.object({
  /** Stable per invoice posting. The connector never creates two vouchers for one key. */
  key: z.string().regex(/^[A-Za-z0-9-]{8,80}$/),
  company: z.object({ name: z.string().min(1), guid: z.string().optional() }),
  voucherType: z.string().min(1),
  voucherKind: z.enum(["sales", "sales_order"]),
  date: z.string().refine(isIsoDate),
  reference: z.string().min(1).refine((s) => !s.includes('"')),
  referenceDate: z.string().refine(isIsoDate),
  voucherNumber: z.string().optional(),
  optional: z.boolean(),
  narration: z.string(),
  party: z.object({
    ledger: z.string().min(1), mailingName: z.string(), address: z.array(z.string()), gstin: z.string(),
    state: z.string(), billWise: z.boolean(),
  }),
  placeOfSupply: z.string(),
  items: z.array(z.object({
    stockItem: z.string().min(1), description: z.string(), qty: decimalString, unit: z.string().min(1),
    rate: decimalString, amount: decimalString, salesLedger: z.string().min(1), godown: z.string().optional(),
  })).min(1),
  /** Charges, taxes, round off. Positive is a credit. */
  ledgers: z.array(z.object({ ledger: z.string().min(1), amount: decimalString })),
  total: decimalString,
  allowDuplicate: z.boolean(),
}).refine((v) => sum([...v.items, ...v.ledgers].map((x) => x.amount)).eq(dec(v.total)), "Voucher does not balance");
export type VoucherPayload = z.infer<typeof voucherPayloadSchema>;

export const companySettingsSchema = z.object({
  voucherTypeGuid: z.string().nullable().default(null),
  /** Optional vouchers don't touch the books until someone regularises them in Tally. */
  optionalVoucher: z.boolean().default(true),
  usePiAsVoucherNumber: z.boolean().default(false),
  salesInterGuid: z.string().nullable().default(null),
  salesIntraGuid: z.string().nullable().default(null),
  roundOffGuid: z.string().nullable().default(null),
  godownGuid: z.string().nullable().default(null),
  partyGroup: z.string().default("Sundry Debtors"),
});
export type CompanySettings = z.infer<typeof companySettingsSchema>;

/** Which Tally master each part of the invoice goes to, by GUID, so renames in Tally don't break it. */
export const mappingSchema = z.object({
  party: z.string().nullable().default(null),
  sales: z.string().nullable().default(null),
  roundOff: z.string().nullable().default(null),
  lines: z.record(z.string(), z.string().nullable()).default({}),
  charges: z.record(z.string(), z.string().nullable()).default({}),
  /** Keyed "IGST@18". */
  taxes: z.record(z.string(), z.string().nullable()).default({}),
  voucherDate: z.string().nullable().default(null),
});
export type Mapping = z.infer<typeof mappingSchema>;
export const emptyMapping = (): Mapping => mappingSchema.parse({});
export const taxKey = (t: { kind: string; rate: string }) => `${t.kind}@${dec(t.rate).toFixed()}`;

export const isInterState = (inv: InvoiceData, companyState: string) => inv.placeOfSupply !== companyState;

export type BuildContext = {
  key: string;
  company: { tallyName: string | null; tallyGuid: string | null; stateCode: string; settings: CompanySettings };
  masters: Map<string, Master>;
  allowDuplicate?: boolean;
};

/** Turns a reviewed invoice into a voucher, or says exactly what is missing. */
export function buildVoucher(inv: InvoiceData, map: Mapping, ctx: BuildContext): { payload: VoucherPayload | null; issues: Issue[] } {
  const issues: Issue[] = [];
  const add = (severity: Issue["severity"], code: string, path: string, message: string) => issues.push({ severity, code, path, message });
  const { settings } = ctx.company;
  const get = (guid: string | null | undefined, path: string, what: string): Master | null => {
    if (!guid) { add("error", "UNMAPPED", path, `Choose ${what}.`); return null; }
    const m = ctx.masters.get(guid);
    if (!m) { add("error", "MASTER_GONE", path, `The Tally master chosen for ${what.replace(/^(a|the) /, "")} no longer exists. Choose another.`); return null; }
    return m;
  };

  if (!ctx.company.tallyName) add("error", "NO_TALLY_COMPANY", "company", "This company isn't linked to a Tally company yet. Set it up in Companies.");
  const vt = settings.voucherTypeGuid ? ctx.masters.get(settings.voucherTypeGuid) : undefined;
  const kind = vt ? voucherKindOf(vt) : null;
  if (!vt || !kind) add("error", "NO_VOUCHER_TYPE", "company", "Choose a Sales or Sales Order voucher type in this company's settings.");

  const party = get(map.party, "party", "the customer ledger");
  const sales = get(map.sales, "sales", "the sales ledger");
  if (party?.gstin && inv.buyer.gstin && party.gstin !== inv.buyer.gstin)
    add("warning", "PARTY_GSTIN", "party", `${party.name} has GSTIN ${party.gstin} in Tally, but the invoice says ${inv.buyer.gstin}.`);

  const godown = settings.godownGuid ? ctx.masters.get(settings.godownGuid)?.name : undefined;
  const unitByName = new Map([...ctx.masters.values()].filter((m) => m.kind === "unit").map((m) => [m.name.toLowerCase(), m]));
  const items: VoucherPayload["items"] = [];
  inv.lines.forEach((l, i) => {
    const path = `lines.${i}`;
    const item = get(map.lines[l.id], path, `a stock item for line ${i + 1}`);
    if (!item) return;
    if (!item.unit) return add("error", "ITEM_NO_UNIT", path, `Line ${i + 1}: ${item.name} has no unit in Tally.`);
    const factor = unitFactor(l.unit || item.unit, item.unit);
    if (!factor) return add("error", "UNIT_MISMATCH", path, `Line ${i + 1} is in ${l.unit}, but ${item.name} is kept in ${item.unit} in Tally. Change the quantity, rate and unit, or choose another item.`);
    const qty = dec(l.qty).times(factor);
    const places = unitByName.get(item.unit.toLowerCase())?.decimals;
    if (places !== undefined && qty.decimalPlaces() > places)
      add("warning", "UNIT_DECIMALS", path, `Line ${i + 1}: Tally keeps ${item.unit} to ${places} decimal places and will round ${qty.toFixed()}.`);
    if (l.hsn && item.hsn && !item.hsn.startsWith(l.hsn) && !l.hsn.startsWith(item.hsn))
      add("warning", "HSN_MISMATCH", path, `Line ${i + 1}: HSN is ${l.hsn} on the invoice and ${item.hsn} in Tally.`);
    if (sales) items.push({ stockItem: item.name, description: l.description, qty: qty.toFixed(), unit: item.unit,
      rate: dec(l.rate).div(factor).toDecimalPlaces(6).toFixed(), amount: money(l.amount), salesLedger: sales.name, ...(godown ? { godown } : {}) });
  });

  const ledgers: VoucherPayload["ledgers"] = [];
  inv.charges.forEach((c, i) => {
    if (dec(c.amount).isZero()) return;
    const m = get(map.charges[c.id], `charges.${i}`, `a ledger for “${c.description.slice(0, 40)}”`);
    if (m) ledgers.push({ ledger: m.name, amount: money(c.amount) });
  });
  inv.taxes.forEach((t, i) => {
    if (dec(t.amount).isZero()) return;
    const m = get(map.taxes[taxKey(t)], `taxes.${i}`, `the ${t.kind} ledger`);
    if (m) ledgers.push({ ledger: m.name, amount: money(t.amount) });
  });
  if (!dec(inv.roundOff).isZero()) {
    const m = get(map.roundOff, "roundOff", "the round off ledger");
    if (m) ledgers.push({ ledger: m.name, amount: money(inv.roundOff) });
  }
  const date = map.voucherDate ?? inv.date;
  if (map.voucherDate && !isIsoDate(map.voucherDate)) add("error", "VOUCHER_DATE", "voucherDate", "Voucher date is invalid.");

  if (issues.some((i) => i.severity === "error") || !party || !vt || !kind || !ctx.company.tallyName) return { payload: null, issues };
  const parsed = voucherPayloadSchema.safeParse({
    key: ctx.key,
    company: { name: ctx.company.tallyName, ...(ctx.company.tallyGuid ? { guid: ctx.company.tallyGuid } : {}) },
    voucherType: vt.name, voucherKind: kind, date, reference: inv.piNumber, referenceDate: inv.date,
    ...(settings.usePiAsVoucherNumber ? { voucherNumber: inv.piNumber } : {}),
    optional: settings.optionalVoucher, narration: inv.notes,
    party: { ledger: party.name, mailingName: inv.buyer.name || party.name, address: inv.buyer.address.split("\n").map((s) => s.trim()).filter(Boolean),
      gstin: inv.buyer.gstin || party.gstin || "", state: party.state || stateName(inv.buyer.gstin.slice(0, 2)) || stateName(inv.placeOfSupply) || "", billWise: party.billWise ?? false },
    placeOfSupply: stateName(inv.placeOfSupply) ?? "", items, ledgers, total: money(inv.grandTotal), allowDuplicate: ctx.allowDuplicate ?? false,
  } satisfies VoucherPayload);
  if (!parsed.success) {
    add("error", "PAYLOAD", "grandTotal", parsed.error.issues[0]?.message ?? "The voucher could not be built.");
    return { payload: null, issues };
  }
  return { payload: parsed.data, issues };
}
