import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { VoucherPayload } from "@tally-bridge/shared";
import { Journal } from "../src/journal";
import { decodeBody, TallyClient } from "../src/tally/client";
import { createMaster, readMasters } from "../src/tally/masters";
import { postVoucher, voucherXml } from "../src/tally/voucher";
import { MockTally } from "./mock-tally";

const company = { name: "Raymond Steel Centre" };
const voucher = (over: Partial<VoucherPayload> = {}): VoucherPayload => ({
  key: "tb-invoice-0001-1", company, voucherType: "Sales", voucherKind: "sales", date: "2026-12-21", reference: "RSC/PI/2026-27/013", referenceDate: "2026-12-21",
  optional: true, narration: "Ref & notes", party: { ledger: "Shree Engineering & Co", mailingName: "Shree", address: ["Wada"], gstin: "", state: "Maharashtra", billWise: true }, placeOfSupply: "Maharashtra",
  items: [{ stockItem: 'MS Pipe 4" NB', description: 'MS Pipe 4" NB, 10 mm thk', qty: "18.3", unit: "Mtr", rate: "2850", amount: "52155.00", salesLedger: "Sales GST Interstate" }],
  ledgers: [{ ledger: "IGST Output", amount: "9387.90" }, { ledger: "Round Off", amount: "0.10" }], total: "61543.00", allowDuplicate: false, ...over,
});

let tally: MockTally, client: TallyClient, dir: string, port: number;
beforeEach(async () => {
  tally = new MockTally(); port = await tally.listen();
  client = new TallyClient(() => ({ host: "127.0.0.1", port }));
  dir = mkdtempSync(join(tmpdir(), "tb-"));
});
afterEach(() => tally.close());
const books = () => tally.company().vouchers;

describe("posting a voucher", () => {
  it("creates it once and reads it back", async () => {
    const r = await postVoucher(client, new Journal(dir), voucher());
    expect(r).toMatchObject({ verified: true, recovered: false, warnings: [], voucherNumber: "1", date: "2026-12-21" });
    expect(books()).toHaveLength(1);
    expect(books()[0]!.optional).toBe(true);
  });
  it("returns the first result when the same job arrives again, even after a restart", async () => {
    const a = await postVoucher(client, new Journal(dir), voucher());
    const b = await postVoucher(client, new Journal(dir), voucher());
    expect(b).toMatchObject({ guid: a.guid, recovered: true });
    expect(tally.imports).toHaveLength(1);
  });
  it("finds the voucher when the connection drops after Tally saved it", async () => {
    tally.fault = "drop-after-save";
    expect(await postVoucher(client, new Journal(dir), voucher())).toMatchObject({ verified: true, recovered: true });
    expect(books()).toHaveLength(1);
  });
  it("recovers after a crash between sending and recording the result", async () => {
    await postVoucher(client, new Journal(dir), voucher());
    const crashed = new Journal(mkdtempSync(join(tmpdir(), "tb-")));
    crashed.start(voucher().key, []);
    expect(await postVoucher(client, crashed, voucher())).toMatchObject({ recovered: true });
    expect(books()).toHaveLength(1);
  });
  it("reports a drop before saving as retryable, and the retry works", async () => {
    tally.fault = "drop-before-save";
    const j = new Journal(dir);
    await expect(postVoucher(client, j, voucher())).rejects.toMatchObject({ code: "NO_ANSWER", retryable: true });
    await postVoucher(client, j, voucher());
    expect(books()).toHaveLength(1);
  });
  it("refuses a PI number somebody already typed into Tally, unless told otherwise", async () => {
    await postVoucher(client, new Journal(dir), voucher({ key: "typed-by-hand" }));
    await expect(postVoucher(client, new Journal(mkdtempSync(join(tmpdir(), "tb-"))), voucher())).rejects.toMatchObject({ code: "DUPLICATE" });
    await postVoucher(client, new Journal(mkdtempSync(join(tmpdir(), "tb-"))), voucher({ allowDuplicate: true }));
    expect(books()).toHaveLength(2);
  });
  it("explains refusals", async () => {
    await expect(postVoucher(client, new Journal(dir), voucher({ ledgers: [{ ledger: "Nope", amount: "9388.00" }] }))).rejects.toMatchObject({ code: "MASTER_MISSING", message: expect.stringContaining("Nope") });
    tally.fault = "silent-refusal";
    await expect(postVoucher(client, new Journal(dir), voucher())).rejects.toMatchObject({ code: "REFUSED", message: expect.stringContaining("Tally.imp") });
    expect(books()).toHaveLength(0);
  });
  it("never posts into another company", async () => {
    await expect(postVoucher(client, new Journal(dir), voucher({ company: { name: "Closed Co" } }))).rejects.toMatchObject({ code: "COMPANY_NOT_OPEN" });
    await expect(postVoucher(client, new Journal(dir), voucher({ company: { ...company, guid: "another" } }))).rejects.toMatchObject({ code: "COMPANY_CHANGED" });
  });
  it("says so when Tally is closed", async () => {
    const off = new TallyClient(() => ({ host: "127.0.0.1", port: 1 }));
    await expect(postVoucher(off, new Journal(dir), voucher())).rejects.toMatchObject({ code: "TALLY_OFFLINE" });
  });
  it("writes debits negative, credits positive, and escapes text", () => {
    const xml = voucherXml(voucher({ ledgers: [{ ledger: "Round Off", amount: "-0.40" }] }));
    expect(xml).toContain("<LEDGERNAME>Round Off</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-0.40</AMOUNT>");
    expect(xml).toContain("<ISPARTYLEDGER>Yes</ISPARTYLEDGER><AMOUNT>-61543.00</AMOUNT><BILLALLOCATIONS.LIST>");
    expect(xml).toContain("Shree Engineering &amp; Co");
    expect(voucherXml(voucher({ voucherKind: "sales_order" }))).toContain("<ORDERDUEDATE>20261221</ORDERDUEDATE>");
  });
});

describe("company details", () => {
  it("reads GSTIN and state, and does without them when Tally doesn't say", async () => {
    expect(await client.details("Raymond Steel Centre")).toEqual({ gstin: "24ABCDE1234F1Z6", state: "Gujarat" });
    expect(await client.details("Remi Steel")).toEqual({ state: "Maharashtra" });
    tally.company().gstin = "24ABCDE1234F1Z7"; // fails its check digit
    expect(await client.details("Raymond Steel Centre")).toEqual({ state: "Gujarat" });
  });
});

describe("masters", () => {
  it("reads every kind with the details the app needs", async () => {
    const all = await readMasters(client, company);
    expect(all.find((m) => m.name === "Shree Engineering & Co")).toMatchObject({ kind: "ledger", gstin: "27AAPFU0939F1ZV", billWise: true, ancestors: ["Steel Customers", "Sundry Debtors", "Current Assets"] });
    expect(all.find((m) => m.name === 'MS Pipe 4" NB')).toMatchObject({ unit: "Mtr", hsn: "7304" });
    expect(all.find((m) => m.kind === "unit" && m.name === "Kgs")?.decimals).toBe(3);
  });
  it("creates once and never overwrites an existing master", async () => {
    const item = { kind: "stock_item" as const, name: "MS Angle 50x50", parent: "Pipes", unit: "Kgs", hsn: "7216", gstRate: "18", applicableFrom: "2026-04-01" };
    const a = await createMaster(client, company, item);
    expect(a).toMatchObject({ name: "MS Angle 50x50", hsn: "7216" });
    expect(await createMaster(client, company, { ...item, name: "ms angle 50X50" })).toEqual(a);
    expect(tally.imports).toHaveLength(1);
    await expect(createMaster(client, company, { ...item, name: "X", unit: "Box" })).rejects.toMatchObject({ code: "MASTER_MISSING" });
  });
});

it("decodes every encoding Tally answers in", () => {
  const s = "<A>स्टील ₹</A>";
  expect(decodeBody(Buffer.from(s))).toBe(s);
  expect(decodeBody(Buffer.from(s, "utf16le"), "text/xml;charset=utf-16")).toBe(s);
  expect(decodeBody(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, "utf16le")]))).toBe(s);
});
