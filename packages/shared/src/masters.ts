import { z } from "zod";

export const MASTER_KINDS = ["ledger", "stock_item", "group", "stock_group", "unit", "godown", "voucher_type"] as const;
export type MasterKind = (typeof MASTER_KINDS)[number];

export const masterSchema = z.object({
  kind: z.enum(MASTER_KINDS),
  guid: z.string().min(1),
  name: z.string().min(1),
  parent: z.string().default(""),
  // Ledger
  gstin: z.string().optional(),
  state: z.string().optional(),
  dutyHead: z.string().optional(),
  billWise: z.boolean().optional(),
  /** Every group above it, nearest first; filled in by the connector. */
  ancestors: z.array(z.string()).optional(),
  // Stock item
  unit: z.string().optional(),
  hsn: z.string().optional(),
  // Unit
  decimals: z.number().int().optional(),
});
export type Master = z.infer<typeof masterSchema>;

const under = (m: Master, ...groups: string[]) =>
  [m.parent, ...(m.ancestors ?? [])].some((g) => groups.includes(g.toLowerCase()));

export const isPartyLedger = (m: Master) => m.kind === "ledger" && under(m, "sundry debtors", "sundry creditors");
export const isTaxLedger = (m: Master) => m.kind === "ledger" && under(m, "duties & taxes");
export const isSalesLedger = (m: Master) => m.kind === "ledger" && under(m, "sales accounts");

export type VoucherKind = "sales" | "sales_order";
/** What a voucher type records, following custom types up to Tally's own. */
export function voucherKindOf(m: Master): VoucherKind | null {
  const chain = [m.name, m.parent, ...(m.ancestors ?? [])].map((s) => s.toLowerCase());
  if (chain.includes("sales order")) return "sales_order";
  if (chain.includes("sales")) return "sales";
  return null;
}
