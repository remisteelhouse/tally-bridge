import { describe, expect, it } from "vitest";
import { firmName, confidentGuess, emptyInvoice, findStateCode, formatINR, isValidGstin, normalizeText, parseAmount, recalculate, suggestItems, suggestParties, todayIST, unitFactor, validateInvoice, financialYear, type InvoiceData, type Master } from "../src";

const codes = (i: InvoiceData, sev = "error") => validateInvoice(i, "2026-12-22").filter((x) => x.severity === sev).map((x) => x.code);
const good = (): InvoiceData => recalculate({ ...emptyInvoice(), seller: { name: "A", gstin: "24ABCDE1234F1Z6" }, buyer: { name: "B", address: "", gstin: "" }, piNumber: "1", date: "2026-12-21", placeOfSupply: "27",
  lines: [{ id: "l1", description: "Plate", hsn: "7208", qty: "3857.49", unit: "Kg", rate: "66.5", amount: "256523.08" }], taxes: [{ kind: "IGST", rate: "18", amount: "0" }] });

describe("numbers", () => {
  it.each([["1,96,427.89", "196427.89"], ["(-) 0.20", "-0.2"], ["(500.00)", "-500"], ["Rs. 12.50", "12.5"], ["₹ 5/-", "5"], ["-3", "-3"], ["", null], ["12 x 4", null], ["1.2.3", null]])("reads %s", (a, b) => expect(parseAmount(a)).toBe(b));
  it("writes Indian grouping", () => { expect(formatINR("1196289")).toBe("11,96,289.00"); expect(formatINR("-999.5")).toBe("-999.50"); });
  it("converts only within a dimension", () => { expect(unitFactor("MT", "Kgs")?.toNumber()).toBe(1000); expect(unitFactor("Kg.", "KGS")?.toNumber()).toBe(1); expect(unitFactor("Mtr", "Kgs")).toBeNull(); expect(unitFactor("Coil", "coil")?.toNumber()).toBe(1); });
});
describe("GST", () => {
  it("checks the GSTIN check digit", () => { expect(isValidGstin("24ABCDE1234F1Z6")).toBe(true); expect(isValidGstin("24ABCDE1234F1Z7")).toBe(false); });
  it("finds states in free text", () => { expect(findStateCode("Maharashtra (27)")).toBe("27"); expect(findStateCode("Delhi Road, Vapi, Gujarat")).toBe("24"); expect(findStateCode("nowhere")).toBeNull(); });
  it("uses India's date and financial year", () => { expect(todayIST(new Date("2026-03-31T20:00:00Z"))).toBe("2026-04-01"); expect(financialYear("2026-03-31").from).toBe("2025-04-01"); });
});
describe("validation", () => {
  it("accepts a sound invoice", () => { expect(codes(good())).toEqual([]); expect(good().grandTotal).toBe("302697.00"); expect(good().roundOff).toBe("-0.23"); });
  it("catches a misread figure", () => {
    const i = good(); i.lines[0]!.qty = "3851.49"; expect(codes(i)).toContain("LINE_AMOUNT");
    const j = good(); j.grandTotal = "302967"; expect(codes(j)).toContain("TOTAL_MISMATCH");
  });
  it("catches the wrong kind of GST", () => {
    const i = good(); i.placeOfSupply = "24"; expect(codes(i)).toContain("TAX_TYPE");
    const j = good(); j.taxes = [{ kind: "CGST", rate: "9", amount: "0" }]; expect(codes(recalculate(j))).toEqual(expect.arrayContaining(["TAX_HALF", "TAX_TYPE"]));
  });
  it("rejects a quote in the PI number, which would break the Tally lookup", () => { expect(codes({ ...good(), piNumber: 'A"1' })).toContain("PI_INVALID"); });
});
describe("matching", () => {
  const item = (name: string, hsn = ""): Master => ({ kind: "stock_item", guid: name, name, parent: "", unit: "Kgs", hsn });
  const ledger = (name: string, gstin?: string): Master => ({ kind: "ledger", guid: name, name, parent: "Sundry Debtors", ...(gstin ? { gstin } : {}) });
  it("ignores counts and spacing", () => expect(normalizeText("MS Pipe 125 X 125 x 4 mm (31 Nos)")).toBe(normalizeText("ms pipe 125x125x4 mm (7 nos)")));
  it("never fills in a neighbouring size", () => {
    const d = "MS Square Pipe 125 x 125 x 4 mm (31 Nos)";
    expect(confidentGuess(d, suggestItems(d, "7306", [item("MS SQ PIPE 125X125X4MM"), item("MS SQ PIPE 125X125X5MM")]))?.name).toBe("MS SQ PIPE 125X125X4MM");
    expect(confidentGuess(d, suggestItems(d, "7306", [item("MS SQ PIPE 125X125X5MM")]))).toBeNull();
    expect(confidentGuess(d, suggestItems(d, "7306", [item("MS Square Pipe")]))).toBeNull();
  });
  it("trusts GSTIN over name", () => {
    const hits = suggestParties("Shree Steel", "27AAPFU0939F1ZV", [ledger("SHREE STEEL PVT LTD", "24ABCDE1234F1Z6"), ledger("Shree Steel Mumbai", "27AAPFU0939F1ZV")]);
    expect(hits[0]).toMatchObject({ name: "Shree Steel Mumbai", exact: true }); expect(hits[1]).toMatchObject({ exact: false });
  });
});

it("drops the year Tally adds to a company's name, and nothing else", () => {
  for (const n of ["Raymond Steel Centre (from 1-Apr-2026)", "Raymond Steel Centre - (From 1-Apr-26)", "Raymond Steel Centre 2026-27", "Raymond Steel Centre (26-27)", "Raymond Steel Centre F.Y. 2026-2027", " Raymond Steel Centre "]) expect(firmName(n)).toBe("Raymond Steel Centre");
  for (const n of ["Steel 99", "Remi Steel House", "24 Carat Traders", "2026-27"]) expect(firmName(n)).toBe(n);
});
