import type { Master } from "./masters";

const STOP = new Set(["the", "and", "of", "thk", "thick", "thickness", "size", "no", "nos", "mm"]);
const WORDS: Record<string, string> = { plates: "plate", sheets: "sheet", pipes: "pipe", angles: "angle", channels: "channel", beams: "beam", sq: "square", rect: "rectangular", hrc: "hr", crc: "cr", galvanised: "gi", galvanized: "gi" };

/** Drops "(31 Nos)" / "(200 mtr)": the count changes on every invoice, the item doesn't. */
export const stripCount = (s: string) =>
  s.replace(/\(\s*[\d.,]+\s*(nos?|pcs?|pieces?|mtrs?|meters?|metres?|kgs?|sheets?|lengths?|bundles?|sets?)\.?\s*\)/gi, " ");

export function normalizeText(s: string): string {
  return stripCount(s).toLowerCase().replace(/[×*]/g, "x").replace(/(\d)\s*x\s*(?=\d)/g, "$1 x ").replace(/[^a-z0-9."'/ ]+/g, " ").replace(/\s+/g, " ").trim();
}
export function tokens(s: string): { words: string[]; nums: string[] } {
  const t = normalizeText(s).replace(/(\d)([a-z])/g, "$1 $2").replace(/([a-z])(\d)/g, "$1 $2");
  const nums = (t.match(/\d+(\.\d+)?/g) ?? []).map((n) => String(Number(n)));
  const words = (t.match(/[a-z]+/g) ?? []).filter((w) => w !== "x" && !STOP.has(w)).map((w) => WORDS[w] ?? w);
  return { words, nums };
}
/** The description without its sizes: "ms plate". Remembers items kept in Tally under one general name. */
export const familyKey = (s: string) => tokens(s).words.join(" ");

function dice(a: string[], b: string[]): number {
  if (!a.length && !b.length) return 1;
  const pool = [...b];
  let hit = 0;
  for (const t of a) { const i = pool.indexOf(t); if (i >= 0) { hit++; pool.splice(i, 1); } }
  return (2 * hit) / (a.length + b.length);
}

export type Suggestion = { guid: string; name: string; score: number; detail?: string };

export function suggestItems(description: string, hsn: string, items: Master[], limit = 5): Suggestion[] {
  const want = tokens(description);
  return items
    .map((m) => {
      const got = tokens(m.name);
      const words = dice(want.words, got.words);
      // An item without sizes is a general item: plausible, never certain.
      const nums = got.nums.length ? dice(want.nums, got.nums) : want.nums.length ? 0.5 : 1;
      let score = words * 0.6 + nums * 0.4;
      if (hsn && m.hsn) score += m.hsn.startsWith(hsn) || hsn.startsWith(m.hsn) ? 0.03 : -0.1;
      return { guid: m.guid, name: m.name, score: Math.max(0, Math.min(1, score)), detail: m.unit };
    })
    .filter((s) => s.score >= 0.4)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** Fills in an item only when nothing else comes close; sizes must match exactly (4 mm is not 5 mm). */
export function confidentGuess(description: string, suggestions: Suggestion[]): Suggestion | null {
  const [first, second] = suggestions;
  if (!first || first.score < 0.85 || (second && first.score - second.score < 0.05)) return null;
  const a = [...tokens(description).nums].sort().join(), b = [...tokens(first.name).nums].sort().join();
  return a === b ? first : null;
}

const COMPANY_NOISE = /\b(m\/s|messrs|pvt|private|ltd|limited|llp|co|company|the)\b/g;
/** Tally adds the year to a company's name when its books are split: "Raymond Steel (from 1-Apr-2026)", "Remi Steel 2026-27". */
export const firmName = (s: string) => s.trim().replace(/[\s,–-]*(\(\s*from\b[^)]*\)|\bfrom\s+\d\S*|\(?\s*(f\.?y\.?\s*)?(20)?\d{2}\s*[-–/]\s*(20)?\d{2}\s*\)?)\s*$/i, "").trim() || s.trim();
export const normalizeParty = (s: string) => s.toLowerCase().replace(COMPANY_NOISE, " ").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();

export function suggestParties(name: string, gstin: string, ledgers: Master[], limit = 5): (Suggestion & { exact: boolean })[] {
  const want = normalizeParty(name);
  return ledgers
    .map((m) => {
      if (gstin && m.gstin === gstin) return { guid: m.guid, name: m.name, score: 1, exact: true, detail: m.gstin };
      const got = normalizeParty(m.name);
      const same = !!want && got === want;
      // Same name but a different GSTIN is another branch or another firm.
      const conflict = !!gstin && !!m.gstin && m.gstin !== gstin;
      const score = same ? (conflict ? 0.7 : 0.97) : dice(want.split(" "), got.split(" ")) * 0.9;
      return { guid: m.guid, name: m.name, score, exact: same && !conflict, detail: m.gstin };
    })
    .filter((s) => s.score >= 0.45)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit);
}
