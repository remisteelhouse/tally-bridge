import type { ConnectorStatus, CompanySettings, InvoiceData, JobError, Mapping, Master, VoucherResult } from "@tally-bridge/shared";
import { sql } from "drizzle-orm";
import { bigserial, boolean, customType, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
const at = (name: string) => timestamp(name, { withTimezone: true });

export type Role = "admin" | "operator" | "viewer";
export const users = pgTable("users", {
  id: uuid().primaryKey().defaultRandom(),
  email: text().notNull().unique(),
  name: text().notNull(),
  role: text().$type<Role>().notNull(),
  passwordHash: text("password_hash").notNull(),
  disabled: boolean().notNull().default(false),
  createdAt: at("created_at").notNull().defaultNow(),
});
export const sessions = pgTable("sessions", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: at("expires_at").notNull(),
}, (t) => [index("sessions_user").on(t.userId)]);

export const connectors = pgTable("connectors", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  revokedAt: at("revoked_at"),
  hostname: text(),
  version: text(),
  lastSeenAt: at("last_seen_at"),
  status: jsonb().$type<ConnectorStatus>(),
  createdAt: at("created_at").notNull().defaultNow(),
});
export const companies = pgTable("companies", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  gstin: text().notNull().default(""),
  stateCode: text("state_code").notNull(),
  connectorId: uuid("connector_id").references(() => connectors.id),
  tallyName: text("tally_name"),
  tallyGuid: text("tally_guid"),
  settings: jsonb().$type<CompanySettings>().notNull(),
  mastersSyncedAt: at("masters_synced_at"),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("companies_name").on(sql`lower(${t.name})`)]);
export const masters = pgTable("masters", {
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  kind: text().notNull(),
  guid: text().notNull(),
  data: jsonb().$type<Master>().notNull(),
}, (t) => [primaryKey({ columns: [t.companyId, t.kind, t.guid] })]);
/** What people chose before, so the next invoice fills itself in. */
export const memories = pgTable("memories", {
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  kind: text().notNull(),
  key: text().notNull(),
  guid: text().notNull(),
  updatedAt: at("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.companyId, t.kind, t.key] })]);

export type InvoiceStatus = "needs_review" | "ready" | "posting" | "posted" | "failed" | "discarded";
export type InvoiceSource = "template" | "ai" | "partial";
export const invoices = pgTable("invoices", {
  id: uuid().primaryKey().defaultRandom(),
  companyId: uuid("company_id").references(() => companies.id),
  status: text().$type<InvoiceStatus>().notNull(),
  source: text().$type<InvoiceSource>().notNull(),
  readNote: text("read_note"),
  fileName: text("file_name").notNull(),
  fileSha256: text("file_sha256").notNull(),
  data: jsonb().$type<InvoiceData>().notNull(),
  original: jsonb().$type<InvoiceData>().notNull(),
  mapping: jsonb().$type<Mapping>().notNull(),
  reviewed: boolean().notNull().default(false),
  // Copied out of `data` for listing and searching.
  piNumber: text("pi_number").notNull().default(""),
  buyerName: text("buyer_name").notNull().default(""),
  invoiceDate: text("invoice_date").notNull().default(""),
  grandTotal: numeric("grand_total").notNull().default("0"),
  version: integer().notNull().default(1),
  /** Goes up when a posted invoice is reopened, giving the next voucher a new key. */
  postRevision: integer("post_revision").notNull().default(1),
  postError: jsonb("post_error").$type<JobError>(),
  tally: jsonb().$type<VoucherResult>(),
  postedAt: at("posted_at"),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: at("created_at").notNull().defaultNow(),
  updatedAt: at("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("invoices_file").on(t.fileSha256).where(sql`${t.status} <> 'discarded'`),
  index("invoices_list").on(t.status, t.createdAt),
  index("invoices_pi").on(t.companyId, sql`lower(${t.piNumber})`),
]);
export const invoiceFiles = pgTable("invoice_files", {
  invoiceId: uuid("invoice_id").primaryKey().references(() => invoices.id, { onDelete: "cascade" }),
  bytes: bytea().notNull(),
});

export type JobStatus = "queued" | "sent" | "succeeded" | "failed" | "cancelled";
export const jobs = pgTable("jobs", {
  id: uuid().primaryKey().defaultRandom(),
  connectorId: uuid("connector_id").notNull().references(() => connectors.id),
  companyId: uuid("company_id").notNull().references(() => companies.id),
  invoiceId: uuid("invoice_id").references(() => invoices.id),
  type: text().$type<"sync_masters" | "create_master" | "post_voucher">().notNull(),
  payload: jsonb().notNull(),
  status: text().$type<JobStatus>().notNull().default("queued"),
  attempts: integer().notNull().default(0),
  result: jsonb(),
  error: jsonb().$type<JobError>(),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: at("created_at").notNull().defaultNow(),
  sentAt: at("sent_at"),
  finishedAt: at("finished_at"),
  expiresAt: at("expires_at").notNull(),
}, (t) => [
  index("jobs_active").on(t.connectorId, t.createdAt).where(sql`${t.status} in ('queued','sent')`),
  // The database itself refuses a second live posting of one invoice.
  uniqueIndex("jobs_one_posting").on(t.invoiceId).where(sql`${t.type} = 'post_voucher' and ${t.status} in ('queued','sent')`),
  uniqueIndex("jobs_one_sync").on(t.companyId).where(sql`${t.type} = 'sync_masters' and ${t.status} in ('queued','sent')`),
]);
export const auditLog = pgTable("audit_log", {
  id: bigserial({ mode: "number" }).primaryKey(),
  at: at("at").notNull().defaultNow(),
  userId: uuid("user_id"),
  who: text().notNull(),
  action: text().notNull(),
  entityId: text("entity_id"),
  detail: jsonb().$type<Record<string, unknown>>(),
}, (t) => [index("audit_entity").on(t.entityId)]);
