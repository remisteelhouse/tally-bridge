import { z } from "zod";
import { D, dec, isDecimal, money, sum } from "./money";
import { STATES, isIsoDate, isValidGstin, stateName, todayIST } from "./gst";

const decimalString = z.string().max(40).refine(isDecimal, "Not a number");
const text = (max: number) => z.string().trim().max(max);

export const TAX_KINDS = ["IGST", "CGST", "SGST", "CESS"] as const;
export type TaxKind = (typeof TAX_KINDS)[number];

export const invoiceLineSchema = z.object({
  id: z.string().min(1).max(64),
  description: text(500),
  hsn: text(16).default(""),
  qty: decimalString,
  unit: text(32).default(""),
  rate: decimalString,
  amount: decimalString,
});
export const invoiceChargeSchema = z.object({ id: z.string().min(1).max(64), description: text(500), amount: decimalString });
export const invoiceTaxSchema = z.object({ kind: z.enum(TAX_KINDS), rate: decimalString, amount: decimalString });

export const invoiceDataSchema = z.object({
  seller: z.object({ name: text(200).default(""), gstin: text(20).default("") }),
  buyer: z.object({ name: text(200).default(""), address: text(1000).default(""), gstin: text(20).default("") }),
  piNumber: text(100).default(""),
  date: text(10).default(""),
  /** Two-digit GST state code. */
  placeOfSupply: text(2).default(""),
  lines: z.array(invoiceLineSchema).max(500),
  /** Freight, loading and so on. A discount is a negative charge. */
  charges: z.array(invoiceChargeSchema).max(50),
  taxes: z.array(invoiceTaxSchema).max(10),
  taxableValue: decimalString,
  roundOff: decimalString,
  grandTotal: decimalString,
  notes: text(2000).default(""),
});
export type InvoiceData = z.infer<typeof invoiceDataSchema>;
export type InvoiceLine = z.infer<typeof invoiceLineSchema>;

export const emptyInvoice = (): InvoiceData => ({
  seller: { name: "", gstin: "" }, buyer: { name: "", address: "", gstin: "" }, piNumber: "", date: "", placeOfSupply: "",
  lines: [], charges: [], taxes: [], taxableValue: "0", roundOff: "0", grandTotal: "0", notes: "",
});

export const lineAmount = (l: Pick<InvoiceLine, "qty" | "rate">) => money(dec(l.qty).times(dec(l.rate)));

/** Recomputes everything below the lines after an edit. Line amounts are kept: the editor sets them when qty or rate change. */
export function recalculate(inv: InvoiceData): InvoiceData {
  const taxable = sum([...inv.lines, ...inv.charges].map((l) => l.amount));
  const taxes = inv.taxes.map((t) => ({ ...t, amount: money(taxable.times(dec(t.rate)).div(100)) }));
  const exact = taxable.plus(sum(taxes.map((t) => t.amount)));
  const total = exact.toDecimalPlaces(0);
  return { ...inv, taxes, taxableValue: money(taxable), roundOff: money(total.minus(exact)), grandTotal: money(total) };
}

export type Issue = { severity: "error" | "warning"; code: string; path: string; message: string };

/** Checks on the document alone. Mapping to Tally is checked when the voucher is built. */
export function validateInvoice(inv: InvoiceData, today = todayIST()): Issue[] {
  const out: Issue[] = [];
  const err = (code: string, path: string, message: string) => out.push({ severity: "error", code, path, message });
  const warn = (code: string, path: string, message: string) => out.push({ severity: "warning", code, path, message });

  if (!inv.piNumber) err("PI_MISSING", "piNumber", "PI number is missing. It is used to stop the same invoice being posted twice.");
  else if (/["\r\n]/.test(inv.piNumber)) err("PI_INVALID", "piNumber", "PI number can't contain a double quote.");
  if (!isIsoDate(inv.date)) err("DATE_INVALID", "date", "Invoice date is missing or invalid.");
  else if (inv.date > today) warn("DATE_FUTURE", "date", "Invoice date is in the future.");
  if (!inv.buyer.name) err("BUYER_MISSING", "buyer.name", "Buyer name is missing.");
  if (inv.buyer.gstin && !isValidGstin(inv.buyer.gstin)) err("BUYER_GSTIN", "buyer.gstin", `Buyer GSTIN ${inv.buyer.gstin} fails its check digit. Correct or clear it.`);
  if (!inv.buyer.gstin) warn("BUYER_NO_GSTIN", "buyer.gstin", "No buyer GSTIN on this invoice.");
  if (!STATES[inv.placeOfSupply]) err("POS_MISSING", "placeOfSupply", "Choose the place of supply.");
  else if (inv.buyer.gstin && isValidGstin(inv.buyer.gstin) && inv.buyer.gstin.slice(0, 2) !== inv.placeOfSupply)
    warn("POS_GSTIN", "placeOfSupply", "Place of supply differs from the state in the buyer's GSTIN.");

  if (!inv.lines.length) err("NO_LINES", "lines", "There are no goods on this invoice.");
  inv.lines.forEach((l, i) => {
    const p = `lines.${i}`;
    if (!l.description) err("LINE_DESC", p, `Line ${i + 1} has no description.`);
    if (dec(l.qty).lte(0)) err("LINE_QTY", p, `Line ${i + 1}: quantity must be more than zero.`);
    if (dec(l.rate).lt(0) || dec(l.amount).lt(0)) err("LINE_NEGATIVE", p, `Line ${i + 1} is negative.`);
    const diff = dec(lineAmount(l)).minus(dec(l.amount)).abs();
    if (diff.gt("1")) err("LINE_AMOUNT", p, `Line ${i + 1}: ${l.qty} × ${l.rate} is ${lineAmount(l)}, but the amount says ${money(l.amount)}.`);
    else if (diff.gt("0.05")) warn("LINE_AMOUNT", p, `Line ${i + 1}: qty × rate differs from the amount by ${money(diff)}.`);
  });

  const taxable = sum([...inv.lines, ...inv.charges].map((l) => l.amount));
  if (!taxable.toDecimalPlaces(2).eq(dec(inv.taxableValue).toDecimalPlaces(2)))
    err("TAXABLE_MISMATCH", "taxableValue", `Goods and charges add up to ${money(taxable)}, but taxable value says ${money(inv.taxableValue)}.`);
  const seen = new Set<string>();
  for (const t of inv.taxes) {
    if (seen.has(`${t.kind}@${t.rate}`)) err("TAX_DUPLICATE", "taxes", `${t.kind} @ ${t.rate}% appears twice.`);
    seen.add(`${t.kind}@${t.rate}`);
  }
  // With one rate per kind the tax can be recomputed exactly; mixed-rate invoices can't be split from the totals alone.
  const singleRate = new Set(inv.taxes.map((t) => t.kind)).size === inv.taxes.length;
  if (singleRate) for (const t of inv.taxes) {
    const diff = taxable.times(dec(t.rate)).div(100).minus(dec(t.amount)).abs();
    if (diff.gt("1")) err("TAX_AMOUNT", "taxes", `${t.kind} @ ${t.rate}% should be ${money(taxable.times(dec(t.rate)).div(100))}, not ${money(t.amount)}.`);
  }
  if (!inv.taxes.length) warn("NO_TAX", "taxes", "No GST on this invoice.");
  const has = (k: TaxKind) => inv.taxes.some((t) => t.kind === k);
  if (has("IGST") && (has("CGST") || has("SGST"))) err("TAX_MIXED", "taxes", "IGST can't be charged together with CGST/SGST.");
  if (has("CGST") !== has("SGST")) err("TAX_HALF", "taxes", "CGST and SGST must be charged together.");
  const sellerState = inv.seller.gstin.slice(0, 2);
  if (STATES[sellerState] && STATES[inv.placeOfSupply]) {
    const inter = sellerState !== inv.placeOfSupply;
    if (inter && has("CGST")) err("TAX_TYPE", "taxes", `Supply from ${stateName(sellerState)} to ${stateName(inv.placeOfSupply)} should carry IGST.`);
    if (!inter && has("IGST")) err("TAX_TYPE", "taxes", `Supply within ${stateName(sellerState)} should carry CGST and SGST.`);
  }

  const total = taxable.plus(sum(inv.taxes.map((t) => t.amount))).plus(dec(inv.roundOff));
  if (!total.toDecimalPlaces(2).eq(dec(inv.grandTotal).toDecimalPlaces(2)))
    err("TOTAL_MISMATCH", "grandTotal", `Everything adds up to ${money(total)}, but the grand total says ${money(inv.grandTotal)}.`);
  if (dec(inv.roundOff).abs().gte(new D(1))) warn("ROUND_OFF", "roundOff", "Round off is ₹1 or more.");
  if (dec(inv.grandTotal).lte(0)) err("TOTAL_ZERO", "grandTotal", "Grand total must be more than zero.");
  return out;
}
