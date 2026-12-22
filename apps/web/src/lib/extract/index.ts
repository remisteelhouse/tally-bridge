import { emptyInvoice, invoiceDataSchema, validateInvoice, type InvoiceData } from "@tally-bridge/shared";
import type { InvoiceSource } from "@/db/schema";
import { aiConfigured, readWithGemini, ReadError } from "./gemini";
import { parseTemplate, readItems } from "./template";

export type Reading = { data: InvoiceData; source: InvoiceSource; note: string | null };
// Problems in the document itself (say, no GSTIN) are not a reason to distrust the reading.
const READ_PROBLEMS = new Set(["PI_MISSING", "DATE_INVALID", "BUYER_MISSING", "NO_LINES", "LINE_DESC", "LINE_QTY", "LINE_AMOUNT", "TAXABLE_MISMATCH", "TAX_AMOUNT", "TOTAL_MISMATCH", "TOTAL_ZERO"]);
const problems = (d: InvoiceData) => validateInvoice(d).filter((i) => i.severity === "error" && READ_PROBLEMS.has(i.code)).length;

/** Text first. AI only when the text doesn't add up, or there is none (a scan). */
export async function readInvoice(bytes: Uint8Array, forceAi = false): Promise<Reading> {
  let fromText: InvoiceData | null = null;
  try {
    const parsed = invoiceDataSchema.safeParse(parseTemplate(await readItems(bytes)));
    if (parsed.success) fromText = parsed.data;
  } catch (e) {
    if (e instanceof Error && /password/i.test(`${e.name} ${e.message}`)) throw new ReadError("This PDF is password protected. Save it without a password and upload it again.");
    if (e instanceof Error && /30 pages/.test(e.message)) throw new ReadError(e.message);
    if (e instanceof Error && /invalid pdf/i.test(`${e.name} ${e.message}`)) throw new ReadError("This PDF is damaged and can't be opened.");
    console.error(JSON.stringify({ level: "warn", msg: "PDF text reading failed", error: String(e) }));
  }
  if (!forceAi && fromText && problems(fromText) === 0) return { data: fromText, source: "template", note: null };
  let note = "This layout couldn't be read completely. Fill in what's missing.";
  if (aiConfigured()) {
    try {
      const ai = invoiceDataSchema.parse(await readWithGemini(bytes));
      if (forceAi || !fromText || problems(ai) <= problems(fromText)) return { data: ai, source: "ai", note: null };
    } catch (e) { note = `${e instanceof ReadError ? e.message : "AI reading failed."} Fill in what's missing, or read it again.`; }
  } else note = "This layout couldn't be read completely, and AI reading isn't set up. Fill in what's missing.";
  return { data: fromText ?? emptyInvoice(), source: "partial", note };
}
