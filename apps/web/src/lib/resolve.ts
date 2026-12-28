import {
  buildVoucher, confidentGuess, dec, familyKey, isInterState, isPartyLedger, isSalesLedger, isTaxLedger, normalizeParty, normalizeText, suggestItems, suggestParties, taxKey, tokens, validateInvoice, voucherKindOf,
  type CompanySettings, type InvoiceData, type Issue, type Mapping, type Master, type Suggestion, type VoucherPayload,
} from "@tally-bridge/shared";

export type Origin = "chosen" | "remembered" | "guess";
export type Memory = Map<string, string>;
export type CompanyInfo = { id: string; name: string; stateCode: string; gstin: string; tallyName: string | null; tallyGuid: string | null; settings: CompanySettings };
export type Resolved = {
  mapping: Mapping; origins: Record<string, Origin>; suggestions: Record<string, Suggestion[]>;
  issues: Issue[]; payload: VoucherPayload | null; ready: boolean;
};

export const memoKey = (kind: string, key: string) => `${kind}\u0000${key}`;
const CHARGES = ["unloading", "loading", "freight", "transport", "cutting", "packing", "insurance", "discount", "crane", "testing"];
/** "Loading charges @ Rs. 0.50/kg on approx 12,970 kg" → "loading": the words around it change every time. */
export const chargeKey = (d: string) => { const t = d.toLowerCase(); return CHARGES.find((c) => t.includes(c)) ?? familyKey(d); };
export const partyKeys = (inv: InvoiceData) => [inv.buyer.gstin && `gstin:${inv.buyer.gstin}`, `name:${normalizeParty(inv.buyer.name)}`].filter(Boolean) as string[];
export const salesKey = (inv: InvoiceData, state: string) => (isInterState(inv, state) ? "inter" : "intra");

/** Fills the mapping in: what this person chose, else what was chosen last time, else a guess that must be confirmed. */
export function resolveInvoice(inv: InvoiceData, own: Mapping, company: CompanyInfo | null, list: Master[], memory: Memory, opts: { key: string; allowDuplicate?: boolean }): Resolved {
  const issues = validateInvoice(inv);
  const origins: Record<string, Origin> = {}, suggestions: Record<string, Suggestion[]> = {};
  if (!company) {
    issues.unshift({ severity: "error", code: "NO_COMPANY", path: "company", message: "Choose which of your companies this invoice belongs to." });
    return { mapping: own, origins, suggestions, issues, payload: null, ready: false };
  }
  const masters = new Map(list.map((m) => [m.guid, m]));
  const pick = (path: string, chosen: string | null | undefined, remembered: (string | undefined)[], guess: () => string | null | undefined): string | null => {
    if (chosen) { origins[path] = "chosen"; return chosen; }
    const known = remembered.find((g) => g && masters.has(g));
    if (known) { origins[path] = "remembered"; return known; }
    const g = guess();
    if (g) { origins[path] = "guess"; return g; }
    return null;
  };
  const only = (ms: Master[]) => (ms.length === 1 ? ms[0]!.guid : null);
  const ledgers = list.filter((m) => m.kind === "ledger"), items = list.filter((m) => m.kind === "stock_item");
  const parties = ledgers.filter(isPartyLedger);

  const partyHits = inv.buyer.name || inv.buyer.gstin ? suggestParties(inv.buyer.name, inv.buyer.gstin, parties) : [];
  suggestions.party = partyHits;
  const exact = partyHits.filter((p) => p.exact);
  const mapping: Mapping = {
    ...own,
    // A name remembered for one GSTIN must not silently serve another firm with the same name.
    party: pick("party", own.party, partyKeys(inv).map((k) => memory.get(memoKey("party", k))).filter((g) => {
      const m = g ? masters.get(g) : undefined;
      return !(inv.buyer.gstin && m?.gstin && m.gstin !== inv.buyer.gstin);
    }), () => (exact.length === 1 ? exact[0]!.guid : null)),
    sales: pick("sales", own.sales, [isInterState(inv, company.stateCode) ? company.settings.salesInterGuid ?? undefined : company.settings.salesIntraGuid ?? undefined, memory.get(memoKey("sales", salesKey(inv, company.stateCode)))],
      () => only(ledgers.filter(isSalesLedger))),
    roundOff: pick("roundOff", own.roundOff, [company.settings.roundOffGuid ?? undefined, memory.get(memoKey("roundOff", ""))], () => only(ledgers.filter((l) => /round/i.test(l.name)))),
    lines: {}, charges: {}, taxes: {},
  };
  inv.lines.forEach((l, i) => {
    const hits = suggestItems(l.description, l.hsn, items);
    suggestions[`lines.${i}`] = hits;
    const family = memory.get(memoKey("family", familyKey(l.description)));
    mapping.lines[l.id] = pick(`lines.${i}`, own.lines[l.id], [memory.get(memoKey("item", normalizeText(l.description))), family], () => confidentGuess(l.description, hits)?.guid);
  });
  inv.charges.forEach((c, i) => {
    const key = chargeKey(c.description);
    const like = ledgers.filter((l) => !isPartyLedger(l) && !isTaxLedger(l) && key.length > 3 && l.name.toLowerCase().includes(key));
    suggestions[`charges.${i}`] = like.slice(0, 5).map((l) => ({ guid: l.guid, name: l.name, score: 0.8, detail: l.parent }));
    mapping.charges[c.id] = pick(`charges.${i}`, own.charges[c.id], [memory.get(memoKey("charge", key))], () => only(like));
  });
  inv.taxes.forEach((t, i) => {
    const rate = dec(t.rate).toFixed();
    const like = ledgers.filter((l) => isTaxLedger(l) && !/input|purchase|itc/i.test(l.name) && new RegExp(`\\b${t.kind}|${t.kind}\\b`, "i").test(`${l.name} ${l.dutyHead ?? ""}`));
    const atRate = like.filter((l) => tokens(l.name).nums.includes(rate));
    suggestions[`taxes.${i}`] = (atRate.length ? atRate : like).slice(0, 5).map((l) => ({ guid: l.guid, name: l.name, score: 0.8, detail: l.parent }));
    mapping.taxes[taxKey(t)] = pick(`taxes.${i}`, own.taxes[taxKey(t)], [memory.get(memoKey("tax", taxKey(t)))], () => only(atRate.length ? atRate : like));
  });

  const built = buildVoucher(inv, mapping, { key: opts.key, company: { tallyName: company.tallyName, tallyGuid: company.tallyGuid, stateCode: company.stateCode, settings: company.settings }, masters, allowDuplicate: opts.allowDuplicate ?? false });
  issues.push(...built.issues);
  if (company.gstin && inv.seller.gstin && company.gstin !== inv.seller.gstin)
    issues.unshift({ severity: "error", code: "WRONG_COMPANY", path: "company", message: `This invoice was issued under GSTIN ${inv.seller.gstin}, but ${company.name} is ${company.gstin}.` });
  const blocked = issues.some((i) => i.severity === "error");
  return { mapping, origins, suggestions, issues, payload: blocked ? null : built.payload, ready: !blocked && !!built.payload && !Object.values(origins).includes("guess") };
}

/** Settings for a company that was only just linked. Fills in what Tally leaves no doubt about; the rest is asked on the invoice. */
export function firstSettings(s: CompanySettings, list: Master[]): CompanySettings {
  const only = (ms: Master[]) => (ms.length === 1 ? ms[0]!.guid : null);
  const types = list.filter((m) => m.kind === "voucher_type" && voucherKindOf(m));
  const sales = list.filter(isSalesLedger), named = (re: RegExp) => only(sales) ?? only(sales.filter((l) => re.test(l.name)));
  return { ...s,
    voucherTypeGuid: s.voucherTypeGuid ?? types.find((m) => m.name.toLowerCase() === "sales")?.guid ?? only(types),
    salesInterGuid: s.salesInterGuid ?? named(/\binter|igst|\boms\b|out\s*(of|side)/i),
    salesIntraGuid: s.salesIntraGuid ?? named(/\bintra|\blocal|\bwithin|cgst|sgst/i),
    roundOffGuid: s.roundOffGuid ?? only(list.filter((m) => m.kind === "ledger" && !isPartyLedger(m) && !isTaxLedger(m) && /\bround/i.test(m.name))) };
}

/** What to remember once Tally has accepted the voucher. */
export function lessons(inv: InvoiceData, map: Mapping, stateCode: string, masters: Map<string, Master>): { kind: string; key: string; guid: string }[] {
  const out = new Map<string, { kind: string; key: string; guid: string }>();
  const learn = (kind: string, key: string, guid: string | null | undefined) => { if (guid) out.set(memoKey(kind, key), { kind, key, guid }); };
  for (const k of partyKeys(inv)) learn("party", k, map.party);
  learn("sales", salesKey(inv, stateCode), map.sales);
  learn("roundOff", "", map.roundOff);
  for (const l of inv.lines) {
    const guid = map.lines[l.id];
    learn("item", normalizeText(l.description), guid);
    // A Tally item without sizes ("MS Plate") stands for every size.
    const m = guid ? masters.get(guid) : undefined;
    if (m && !tokens(m.name).nums.length && familyKey(l.description)) learn("family", familyKey(l.description), guid);
  }
  for (const c of inv.charges) learn("charge", chargeKey(c.description), map.charges[c.id]);
  for (const t of inv.taxes) learn("tax", taxKey(t), map.taxes[taxKey(t)]);
  return [...out.values()];
}
