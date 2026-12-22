// GST state codes with the names TallyPrime uses.
export const STATES: Record<string, string> = {
  "01": "Jammu & Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand",
  "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim",
  "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya",
  "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh",
  "24": "Gujarat", "26": "Dadra & Nagar Haveli and Daman & Diu", "27": "Maharashtra", "29": "Karnataka", "30": "Goa",
  "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry", "35": "Andaman & Nicobar Islands",
  "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh", "97": "Other Territory",
};
const ALIASES: Record<string, string> = {
  orissa: "21", pondicherry: "34", uttaranchal: "05", "new delhi": "07", "jammu and kashmir": "01",
  "daman and diu": "26", "dadra and nagar haveli": "26", silvassa: "26", daman: "26", "andaman and nicobar islands": "35",
};
const norm = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
const BY_NAME = new Map(Object.entries(STATES).map(([code, name]) => [norm(name), code]));
for (const [k, v] of Object.entries(ALIASES)) BY_NAME.set(k, v);

export const stateName = (code: string | null | undefined): string | undefined => (code ? STATES[code] : undefined);

/** Finds a state code in "Maharashtra (27)", "27-Maharashtra", "Gujarat", or free text such as an address. */
export function findStateCode(text: string | null | undefined): string | null {
  if (!text) return null;
  const digits = text.match(/^\s*(\d{2})\b|\(\s*(\d{2})\s*\)/);
  const code = digits?.[1] ?? digits?.[2];
  if (code && STATES[code]) return code;
  const t = ` ${norm(text)} `;
  let best: { code: string; at: number } | null = null;
  // The last state named wins: addresses end with the state.
  for (const [name, c] of BY_NAME) {
    const at = t.lastIndexOf(` ${name} `);
    if (at >= 0 && (!best || at > best.at)) best = { code: c, at };
  }
  return best?.code ?? null;
}

export const GSTIN_RE = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/;
const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** Format plus check digit, so one misread character is caught. */
export function isValidGstin(gstin: string): boolean {
  if (!new RegExp(`^${GSTIN_RE.source}$`).test(gstin) || !STATES[gstin.slice(0, 2)]) return false;
  let total = 0;
  for (let i = 0; i < 14; i++) {
    const p = CHARS.indexOf(gstin[i]!) * (i % 2 ? 2 : 1);
    total += Math.floor(p / 36) + (p % 36);
  }
  return CHARS[(36 - (total % 36)) % 36] === gstin[14];
}

/** 1 April that starts the financial year holding an ISO date. */
export function financialYear(iso: string): { from: string; to: string } {
  const y = Number(iso.slice(0, 4));
  const start = Number(iso.slice(5, 7)) >= 4 ? y : y - 1;
  return { from: `${start}-04-01`, to: `${start + 1}-03-31` };
}
export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
/** Today in India, whatever the server's time zone. */
export const todayIST = (now = new Date()): string => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
