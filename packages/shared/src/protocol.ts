import { z } from "zod";
import { masterSchema } from "./masters";
import { voucherPayloadSchema } from "./voucher";

export const PROTOCOL_VERSION = 1;
export const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
export const CLOSE = { UNAUTHORIZED: 4001, REPLACED: 4002, IN_USE: 4003, BAD_VERSION: 4004 } as const;

const companyRef = z.object({ name: z.string().min(1), guid: z.string().optional() });
export const tallyCompanySchema = z.object({
  name: z.string(), guid: z.string().default(""),
  /** From Tally's own company and GST registration details, when it gives them. */
  gstin: z.string().optional(), state: z.string().optional(),
});
export type TallyCompany = z.infer<typeof tallyCompanySchema>;

export const createMasterSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ledger"), name: z.string().trim().min(1).max(200), parent: z.string().trim().min(1), applicableFrom: z.string(),
    party: z.object({ address: z.array(z.string()), gstin: z.string(), state: z.string() }).nullable() }),
  z.object({ kind: z.literal("stock_item"), name: z.string().trim().min(1).max(200), parent: z.string().trim(), unit: z.string().trim().min(1),
    hsn: z.string().trim(), gstRate: z.string().nullable(), applicableFrom: z.string() }),
]);
export type CreateMaster = z.infer<typeof createMasterSchema>;

export const jobSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("sync_masters"), payload: z.object({ company: companyRef }) }),
  z.object({ type: z.literal("create_master"), payload: z.object({ company: companyRef, master: createMasterSchema }) }),
  z.object({ type: z.literal("post_voucher"), payload: voucherPayloadSchema }),
]);
export type Job = z.infer<typeof jobSchema>;
export type JobType = Job["type"];

export const voucherResultSchema = z.object({
  guid: z.string(), masterId: z.string(), voucherNumber: z.string(), date: z.string(),
  /** False when Tally accepted the voucher but it couldn't be read back. */
  verified: z.boolean(),
  /** True when an earlier attempt had already created it. */
  recovered: z.boolean(),
  optional: z.boolean().default(false),
  warnings: z.array(z.string()),
});
export type VoucherResult = z.infer<typeof voucherResultSchema>;
export const syncResultSchema = z.object({ masters: z.array(masterSchema) });
export const createMasterResultSchema = z.object({ master: masterSchema });

export const jobErrorSchema = z.object({
  code: z.string(), message: z.string(),
  /** Trying again without changing anything could work. */
  retryable: z.boolean().default(false),
  detail: z.record(z.string(), z.unknown()).optional(),
});
export type JobError = z.infer<typeof jobErrorSchema>;

export const connectorStatusSchema = z.object({
  tallyReachable: z.boolean(), companies: z.array(tallyCompanySchema), error: z.string().nullable(),
});
export type ConnectorStatus = z.infer<typeof connectorStatusSchema>;

/** One proforma invoice as the connector's window lists it. */
export const trackedPiSchema = z.object({
  id: z.string(),
  /** The voucher key it is or would be posted under, to compare with the connector's own record. */
  key: z.string(),
  piNumber: z.string(), fileName: z.string(), buyer: z.string(), company: z.string().nullable(), date: z.string(), total: z.string(),
  status: z.enum(["needs_review", "ready", "posting", "failed", "posted"]),
  problem: z.string().nullable(), voucherNumber: z.string().nullable(), optional: z.boolean(), postedAt: z.string().nullable(),
});
export type TrackedPi = z.infer<typeof trackedPiSchema>;
/** Pending: not in Tally yet. Resolved: Tally has the voucher. The lists hold the newest PI_LIMIT; the counts are complete. */
export const piListSchema = z.object({ pending: z.array(trackedPiSchema), resolved: z.array(trackedPiSchema), pendingCount: z.number(), resolvedCount: z.number() });
export type PiList = z.infer<typeof piListSchema>;
export const PI_LIMIT = 1000;

export const clientMessageSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("hello"), protocol: z.number(), instanceId: z.string().min(1).max(100), version: z.string().max(40), hostname: z.string().max(200),
    /** What this connector understands beyond the basics, so older ones aren't sent messages they don't know. */
    features: z.array(z.string()).optional() }),
  z.object({ t: z.literal("status"), status: connectorStatusSchema }),
  z.object({ t: z.literal("result"), jobId: z.string(), ok: z.literal(true), result: z.unknown() }),
  z.object({ t: z.literal("error"), jobId: z.string(), error: jobErrorSchema }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

export const serverMessageSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("welcome"), connectorName: z.string() }),
  z.object({ t: z.literal("job"), id: z.string(), job: jobSchema }),
  z.object({ t: z.literal("pis"), list: piListSchema }),
  z.object({ t: z.literal("ack"), jobId: z.string() }),
]);
export type ServerMessage = z.infer<typeof serverMessageSchema>;
