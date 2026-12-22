import { validateInvoice } from "@tally-bridge/shared";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readInvoice } from "@/lib/extract";
const pdf = (n: string) => readFileSync(new URL(`./fixtures/${n}.pdf`, import.meta.url));
const errors = (d: Parameters<typeof validateInvoice>[0]) => validateInvoice(d, "2026-12-22").filter((i) => i.severity === "error");
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("reading the text of a PDF", () => {
  it("reads an inter-state invoice with charges", async () => {
    const r = await readInvoice(pdf("igst"));
    expect(r).toMatchObject({ source: "template", note: null });
    expect(errors(r.data)).toEqual([]);
    expect(r.data).toMatchObject({ piNumber: "ASC/PI/2026-27/001", date: "2026-12-21", placeOfSupply: "27", buyer: { name: "TEST ENERGY WORKS", address: "Wada, Palghar, Maharashtra" }, notes: "Proforma ASC/PI/2026-27/001. Shed-2 material" });
    expect(r.data.lines[1]).toMatchObject({ description: 'MS Pipe 4" NB, 10 mm thk', hsn: "7304", qty: "18.3", unit: "Mtr", rate: "2850" });
    expect(r.data.charges.map((c) => c.description)).toEqual(["Loading charges @ Rs. 0.50/kg on approx 12,970 kg (incl. pipe approx 480 kg and other loose material)", "Freight charges"]);
  });
  it("reads CGST/SGST, a discount, a wrapped description, M/s and tonnes", async () => {
    const { data } = await readInvoice(pdf("cgst"));
    expect(errors(data)).toEqual([]);
    expect(data.buyer.name).toBe("LOCAL FABRICATORS");
    expect(data.date).toBe("2026-04-03");
    expect(data.lines[0]!.description).toMatch(/^MS Plate 1250 .* bundled in lots of five$/);
    expect(data.charges[0]!.amount).toBe("-500");
    expect(data.taxes.map((t) => t.kind)).toEqual(["CGST", "SGST"]);
  });
  it("reads goods running over several pages", async () => {
    const { data, source } = await readInvoice(pdf("long"));
    expect(source).toBe("template");
    expect(errors(data)).toEqual([]);
    expect(data.lines).toHaveLength(60);
    expect(data.lines[59]!.description).toBe("MS Beam 160 x 75 mm (60 Nos)");
  });
  it("leaves a scan to be filled in by hand when AI is off", async () => expect(await readInvoice(pdf("scan"))).toMatchObject({ source: "partial", note: expect.stringContaining("AI reading isn't set up") }));
  it("explains a damaged file", async () => { await expect(readInvoice(Buffer.from("%PDF-1.4 nonsense"))).rejects.toThrow(/damaged/); });
});

describe("AI reading", () => {
  const answer = { sellerName: "ACME", sellerGstin: "24AAEPB8695G1ZN", buyerName: "B", buyerAddress: "Pune", buyerGstin: "", piNumber: "9", date: "2026-12-01", placeOfSupply: "Maharashtra", reference: "",
    lines: [{ description: "Plate", hsn: "7208", qty: "1,000", unit: "Kg", rate: "50.00", amount: "50,000.00" }], charges: [], taxes: [{ kind: "IGST", ratePercent: "18", amount: "9,000.00" }], taxableValue: "50,000.00", roundOff: "0", grandTotal: "59,000.00" };
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const said = (a: unknown) => reply({ candidates: [{ content: { parts: [{ text: JSON.stringify(a) }] } }] });
  it("moves to the next model when the free limit is used up", async () => {
    vi.stubEnv("GEMINI_API_KEY", "k"); vi.spyOn(console, "error").mockImplementation(() => {});
    const f = vi.fn().mockResolvedValueOnce(reply({}, 429)).mockResolvedValueOnce(said(answer)); vi.stubGlobal("fetch", f);
    const r = await readInvoice(pdf("scan"));
    expect(r.source).toBe("ai"); expect(errors(r.data)).toEqual([]); expect(f).toHaveBeenCalledTimes(2);
  });
  it("isn't called when the text already adds up", async () => {
    vi.stubEnv("GEMINI_API_KEY", "k"); const f = vi.fn(); vi.stubGlobal("fetch", f);
    await readInvoice(pdf("igst")); expect(f).not.toHaveBeenCalled();
  });
  it("still opens the invoice when every model fails", async () => {
    vi.stubEnv("GEMINI_API_KEY", "k"); vi.spyOn(console, "error").mockImplementation(() => {}); vi.stubGlobal("fetch", vi.fn(async () => reply({}, 429)));
    expect(await readInvoice(pdf("scan"))).toMatchObject({ source: "partial", note: expect.stringContaining("free AI limit") });
  });
});
