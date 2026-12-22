import type { ClientMessage, VoucherResult } from "@tally-bridge/shared";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, writeAtomic } from "./config";

type Posting = { startedAt: number; /** Vouchers with this reference that were there before us. */ preexisting: string[]; done?: VoucherResult };
type State = { postings: Record<string, Posting>; unsent: Record<string, ClientMessage> };
const KEEP_MS = 400 * 86_400_000;

/**
 * What this computer has sent to Tally, kept on disk. "Started" is written before the voucher goes out, so after a
 * crash or power cut we know to look for it in Tally instead of sending it again.
 */
export class Journal {
  private file: string;
  private state: State = { postings: {}, unsent: {} };
  constructor(dir = DATA_DIR) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "journal.json");
    if (existsSync(this.file)) {
      try { this.state = { ...this.state, ...JSON.parse(readFileSync(this.file, "utf8")) }; }
      catch { renameSync(this.file, `${this.file}.corrupt-${Date.now()}`); }
    }
    for (const [k, p] of Object.entries(this.state.postings)) if (Date.now() - p.startedAt > KEEP_MS) delete this.state.postings[k];
  }
  private save() { writeAtomic(this.file, JSON.stringify(this.state)); }
  posting(key: string): Posting | undefined { return this.state.postings[key]; }
  start(key: string, preexisting: string[]) { this.state.postings[key] = { startedAt: Date.now(), preexisting }; this.save(); }
  finish(key: string, done: VoucherResult) {
    this.state.postings[key] = { ...(this.state.postings[key] ?? { startedAt: Date.now(), preexisting: [] }), done };
    this.save();
  }
  /** Tally refused it outright, so nothing was created. */
  clear(key: string) { delete this.state.postings[key]; this.save(); }

  keepUnsent(jobId: string, msg: ClientMessage) { this.state.unsent[jobId] = msg; this.save(); }
  acknowledge(jobId: string) { if (this.state.unsent[jobId]) { delete this.state.unsent[jobId]; this.save(); } }
  unsent(): ClientMessage[] { return Object.values(this.state.unsent); }
}
