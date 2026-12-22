import { XMLParser } from "fast-xml-parser";

/** Escapes text and drops characters XML 1.0 forbids. */
export const esc = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
export const tag = (name: string, value: string | boolean | undefined | null): string =>
  value === undefined || value === null || value === "" ? "" : `<${name}>${typeof value === "boolean" ? (value ? "Yes" : "No") : esc(value)}</${name}>`;

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** Decodes entities. Tally marks built-in names with control characters such as &#4;, which are dropped. */
export function unescape(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] !== "#") return NAMED[e.toLowerCase()] ?? all;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code < 32 && code !== 9 && code !== 10 ? "" : code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

export type Node = { [key: string]: Node | Node[] | string | undefined };
const parser = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: "@", parseTagValue: false, parseAttributeValue: false,
  // Entities are decoded by us; the parser's own expansion is capped and would trip on large ledgers lists.
  processEntities: false, trimValues: true,
});
export function parseXml(xml: string): Node {
  // eslint-disable-next-line no-control-regex
  return parser.parse(xml.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")) as Node;
}
export const list = (v: Node[string]): Node[] => (v === undefined ? [] : Array.isArray(v) ? v : [v as Node]).map((n) => (typeof n === "string" ? { "#text": n } : n));
export function text(v: Node[string]): string {
  const first = Array.isArray(v) ? v[0] : v;
  if (first === undefined) return "";
  return unescape(typeof first === "string" ? first : typeof first["#text"] === "string" ? first["#text"] : "").trim();
}
/** Every value of a tag at any depth, in document order. */
export function deep(node: Node[string], name: string, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => deep(n, name, out));
  else if (node && typeof node === "object") for (const [k, v] of Object.entries(node)) {
    if (k === name) list(v).forEach((n) => { const t = text(n); if (t) out.push(t); });
    else deep(v, name, out);
  }
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const compactDate = (iso: string) => iso.replaceAll("-", "");
export const tallyDate = (iso: string) => `${Number(iso.slice(8))}-${MONTHS[Number(iso.slice(5, 7)) - 1]}-${iso.slice(0, 4)}`;
export const isoDate = (d: string) => (/^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : d);

type CollectionSpec = { id: string; type: string; fetch: string[]; company?: string; filter?: string; from?: string; to?: string };
/** An export of one collection. Names start with TallyBridge so an add-on's own definitions can't answer instead. */
export function collectionRequest({ id, type, fetch, company, filter, from, to }: CollectionSpec): string {
  return `<?xml version="1.0" encoding="utf-16"?><ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>TallyBridge${id}</ID></HEADER>` +
    `<BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${tag("SVCURRENTCOMPANY", company)}` +
    `${from ? tag("SVFROMDATE", tallyDate(from)) : ""}${to ? tag("SVTODATE", tallyDate(to)) : ""}</STATICVARIABLES>` +
    `<TDL><TDLMESSAGE><COLLECTION NAME="TallyBridge${id}" ISMODIFY="No"><TYPE>${type}</TYPE><FETCH>${fetch.join(",")}</FETCH>${filter ? "<FILTER>TallyBridgeFilter</FILTER>" : ""}</COLLECTION>` +
    `${filter ? `<SYSTEM TYPE="Formulae" NAME="TallyBridgeFilter">${esc(filter)}</SYSTEM>` : ""}</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}
export function importRequest(id: "Vouchers" | "All Masters", company: string, message: string): string {
  return `<?xml version="1.0" encoding="utf-16"?><ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Import</TALLYREQUEST><TYPE>Data</TYPE><ID>${id}</ID></HEADER>` +
    `<BODY><DESC><STATICVARIABLES>${tag("SVCURRENTCOMPANY", company)}</STATICVARIABLES></DESC><DATA><TALLYMESSAGE xmlns:UDF="TallyUDF">${message}</TALLYMESSAGE></DATA></BODY></ENVELOPE>`;
}
