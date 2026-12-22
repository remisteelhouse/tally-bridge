import { D, dec, emptyInvoice, findStateCode, GSTIN_RE, isIsoDate, parseAmount, type InvoiceData, type TaxKind } from "@tally-bridge/shared";
import { getDocumentProxy } from "unpdf";

export type Item = { s: string; x: number; r: number; y: number; h: number };
type Row = { y: number; items: Item[] };

export async function readItems(bytes: Uint8Array): Promise<Item[][]> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes), { isEvalSupported: false } as never);
  try {
    if (pdf.numPages > 30) throw new Error("This PDF has more than 30 pages.");
    const pages: Item[][] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const height = page.getViewport({ scale: 1 }).height;
      const content = await page.getTextContent();
      pages.push((content.items as { str?: string; transform?: number[]; width?: number }[]).flatMap((i) => {
        if (!i.str?.trim() || !i.transform) return [];
        const x = i.transform[4]!, h = Math.abs(i.transform[3]!) || 10;
        return [{ s: i.str.trim(), x, r: x + (i.width ?? 0), y: height - i.transform[5]!, h }];
      }));
    }
    return pages;
  } finally { await pdf.loadingTask.destroy(); }
}

function toRows(items: Item[]): Row[] {
  const rows: Row[] = [];
  for (const i of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last.y - i.y) < 3) last.items.push(i); else rows.push({ y: i.y, items: [i] });
  }
  rows.forEach((r) => r.items.sort((a, b) => a.x - b.x));
  return rows;
}
const join = (items: Item[]) => items.map((i) => i.s).join(" ").replace(/\s+/g, " ").trim();
const isAmount = (s: string) => /\d/.test(s) && parseAmount(s) !== null;

export function parseDate(s: string): string {
  const m = s.match(/(\d{1,2})[-/. ]([A-Za-z]{3,9}|\d{1,2})[-/., ]+(\d{4}|\d{2})\b/);
  if (!m) return "";
  const month = /^\d/.test(m[2]!) ? Number(m[2]) : ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[2]!.slice(0, 3).toLowerCase()) + 1;
  const iso = `${m[3]!.length === 2 ? `20${m[3]}` : m[3]}-${String(month).padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  return isIsoDate(iso) ? iso : "";
}

/** Multi-line cells: lines closer together than rows are belong to one cell. */
function cells(items: Item[], anchors: number[]): Map<number, string> {
  const out = new Map<number, string>();
  if (!anchors.length) return out;
  const lines = toRows(items);
  const groups: Row[][] = [];
  for (const l of lines) {
    const g = groups[groups.length - 1], prev = g?.[g.length - 1];
    if (g && prev && l.y - prev.y < (l.items[0]?.h ?? 9) * 1.45) g.push(l); else groups.push([l]);
  }
  const nearest = (y: number) => anchors.reduce((best, a, i) => (Math.abs(a - y) < Math.abs(anchors[best]! - y) ? i : best), 0);
  const put = (i: number, ls: Row[]) => out.set(i, [out.get(i), ...ls.map((l) => join(l.items))].filter(Boolean).join(" "));
  for (const g of groups) {
    const top = g[0]!.y - 4, bottom = g[g.length - 1]!.y + 4;
    const inside = anchors.filter((a) => a >= top && a <= bottom).length;
    // Tightly set rows look like one block; then each line goes to its own row.
    if (inside > 1) g.forEach((l) => put(nearest(l.y), [l])); else put(nearest((g[0]!.y + g[g.length - 1]!.y) / 2), g);
  }
  return out;
}

const TAX = /\b(IGST|CGST|SGST|UTGST|CESS)\b[^\d%]*(\d+(?:\.\d+)?)\s*%/i;
const LABELS = { pi: /^(?:P\.?I\.?|proforma(?: invoice)?|invoice|quotation)\s*(?:no|number|#)\.?\s*:?\s*/i, date: /^(?:P\.?I\.?\s*|invoice\s*)?date(?:d)?\s*:?\s*/i, pos: /^place of supply\s*:?\s*/i };

/**
 * Reads the proforma layout both companies use, straight from the PDF's text: free, instant, and nothing leaves the server.
 * It never guesses silently; the caller checks the arithmetic of whatever comes back.
 */
export function parseTemplate(pages: Item[][]): InvoiceData {
  const inv = emptyInvoice();
  const id = (() => { let n = 0; return (p: string) => `${p}${++n}`; })();
  const first = toRows(pages[0] ?? []);

  // Letterhead
  const titleAt = first.findIndex((r) => /pro\s*-?forma\s+invoice/i.test(join(r.items)));
  const head = first.slice(0, Math.max(titleAt, 0));
  inv.seller.name = head[0] ? join(head[0].items) : "";
  inv.seller.gstin = head.map((r) => join(r.items)).join(" ").toUpperCase().match(GSTIN_RE)?.[0] ?? "";

  // Buyer on the left, invoice details on the right
  const isHeader = (r: Row) => /description|particulars/i.test(join(r.items)) && /amount/i.test(join(r.items));
  const tableAt = first.findIndex(isHeader);
  const block = first.slice(titleAt + 1, tableAt < 0 ? undefined : tableAt).flatMap((r) => r.items);
  const split = Math.min(...block.filter((i) => LABELS.pi.test(`${i.s} `) || LABELS.date.test(`${i.s} `)).map((i) => i.x)) - 4;
  const left = toRows(block.filter((i) => i.x < split)).map((r) => join(r.items));
  const right = toRows(block.filter((i) => i.x >= split)).map((r) => join(r.items));
  for (const line of right) {
    if (!inv.piNumber && LABELS.pi.test(line)) inv.piNumber = line.replace(LABELS.pi, "").trim();
    else if (!inv.date && LABELS.date.test(line)) inv.date = parseDate(line);
    else if (LABELS.pos.test(line)) inv.placeOfSupply = findStateCode(line.replace(LABELS.pos, "")) ?? "";
  }
  const shipAt = left.findIndex((l) => /^(ship|deliver|consignee)/i.test(l));
  const buyer = (shipAt >= 0 ? left.slice(0, shipAt) : left).map((l) => l.replace(/^(bill(ed)? to|buyer|customer|to)\s*:?\s*/i, "").replace(/^M\/s\.?\s*/i, "")).filter(Boolean);
  inv.buyer.gstin = buyer.join(" ").toUpperCase().match(GSTIN_RE)?.[0] ?? "";
  const rest = buyer.filter((l) => !/^(gstin|gst no|contact|phone|mob|email|tel|kind attn|attn)/i.test(l));
  inv.buyer.name = rest[0] ?? "";
  inv.buyer.address = rest.slice(1).join("\n");
  inv.placeOfSupply ||= inv.buyer.gstin.slice(0, 2) || findStateCode(inv.buyer.address) || "";

  // Goods, across pages
  let totals = false;
  for (const page of pages) {
    if (totals) break;
    const rows = toRows(page);
    const start = rows.findIndex(isHeader);
    if (start < 0) continue;
    const header = rows[start]!.items;
    const col = (re: RegExp) => header.find((i) => re.test(i.s));
    const desc = col(/description|particulars/i)!, amount = col(/amount/i)!, hsn = col(/hsn/i), sr = header[0]!;
    const body = rows.slice(start + 1);
    const endAt = body.findIndex((r) => /^(taxable value|sub\s*-?total|total\b|grand total|amount in words)/i.test(join(r.items)));
    const area = (endAt < 0 ? body : body.slice(0, endAt)).filter((r) => !/^(page \d|continued|this is a proforma)/i.test(join(r.items))).flatMap((r) => r.items);
    const anchors = area.filter((i) => i.r > amount.x && isAmount(i.s) && i.x > desc.r);
    const ys = anchors.map((a) => a.y);
    const next = hsn ?? header.find((i) => i.x > desc.r) ?? amount;
    const inDesc = (i: Item) => i.x >= Math.min(desc.x, sr.r) - 6 && i.x < next.x - 8 && !(i.x < desc.x - 6 && /^\d+$/.test(i.s));
    const descriptions = cells(area.filter(inDesc), ys);

    anchors.forEach((a, n) => {
      const description = descriptions.get(n) ?? "";
      const amt = parseAmount(a.s)!;
      const mid = area.filter((i) => Math.abs(i.y - a.y) < 4 && i !== a && !inDesc(i) && i.x > desc.x).flatMap((i) =>
        // "2,766.59 Kg" printed as one run
        (i.s.match(/^([\d,.]+)\s+([A-Za-z.]+)$/)?.slice(1) ?? [i.s]).map((s) => ({ ...i, s })));
      const code = mid.find((i) => /^\d{4,8}$/.test(i.s) && (!hsn || Math.abs((i.x + i.r) / 2 - (hsn.x + hsn.r) / 2) < 30));
      const numbers = mid.filter((i) => i !== code && isAmount(i.s)).map((i) => parseAmount(i.s)!);
      const unit = mid.find((i) => /^[A-Za-z][A-Za-z. ]*$/.test(i.s))?.s.replace(/\.$/, "") ?? "";
      if (numbers.length >= 2) inv.lines.push({ id: id("l"), description, hsn: code?.s ?? "", qty: numbers[0]!, unit, rate: numbers[1]!, amount: amt });
      else inv.charges.push({ id: id("c"), description: description || "Charge", amount: /^(less|discount)/i.test(description) && dec(amt).gt(0) ? new D(amt).neg().toFixed() : amt });
    });

    if (endAt >= 0) {
      totals = true;
      for (const r of body.slice(endAt)) {
        const value = parseAmount(r.items[r.items.length - 1]!.s);
        const label = join(r.items.slice(0, -1));
        if (/^amount in words|^terms/i.test(join(r.items))) break;
        if (value === null || !label) continue;
        const tax = label.match(TAX);
        if (tax) inv.taxes.push({ kind: tax[1]!.toUpperCase().replace("UTGST", "SGST") as TaxKind, rate: new D(tax[2]!).toFixed(), amount: value });
        else if (/taxable|sub\s*-?total/i.test(label)) inv.taxableValue = value;
        else if (/round/i.test(label)) inv.roundOff = value;
        else if (/grand total|net (amount|payable)|^total/i.test(label)) inv.grandTotal = value;
        else inv.charges.push({ id: id("c"), description: label, amount: value });
      }
    }
  }
  // "Ref.: AKR Silo-3 and Screw-3 material" becomes the narration.
  const ref = pages.flatMap((p) => toRows(p)).map((r) => join(r.items)).map((l) => l.match(/\bref\.?\s*:\s*(.+?)(?:\.?$)/i)?.[1]).find(Boolean);
  inv.notes = [inv.piNumber && `Proforma ${inv.piNumber}`, ref].filter(Boolean).join(". ");
  return inv;
}
