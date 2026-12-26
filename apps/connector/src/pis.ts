import { piListSchema, type PiList, type TrackedPi } from "@tally-bridge/shared";
import { join } from "node:path";
import { readJson, writeAtomic } from "./config";
import type { Journal } from "./journal";

const EMPTY: PiList = { pending: [], resolved: [], pendingCount: 0, resolvedCount: 0 };

/** Which PIs are pending and which are in Tally. The web app decides; the last answer is kept on disk for when it can't be reached. */
export class PiStore {
  private file: string;
  private list = EMPTY;
  updatedAt: string | null = null;
  constructor(dir: string, private journal: Journal) {
    this.file = join(dir, "pis.json");
    const kept = readJson(this.file) as { updatedAt?: string; list?: unknown } | null;
    const read = piListSchema.safeParse(kept?.list);
    if (read.success) { this.list = read.data; this.updatedAt = kept?.updatedAt ?? null; }
  }
  save(list: PiList) { this.list = list; this.updatedAt = new Date().toISOString(); this.write(); }
  /** Another web app has other PIs. */
  clear() { this.list = EMPTY; this.updatedAt = null; this.write(); }
  private write() { writeAtomic(this.file, JSON.stringify({ updatedAt: this.updatedAt, list: this.list })); }

  /** A voucher this computer has put into Tally counts as resolved even before the web app has heard of it. */
  view(): PiList {
    const done: TrackedPi[] = [], pending: TrackedPi[] = [];
    for (const p of this.list.pending) {
      const posting = this.journal.posting(p.key);
      if (posting?.done) done.push({ ...p, status: "posted", problem: null, voucherNumber: posting.done.voucherNumber || null, optional: posting.done.optional ?? false, postedAt: new Date(posting.startedAt).toISOString() });
      else pending.push(p);
    }
    return { pending, resolved: [...done, ...this.list.resolved], pendingCount: this.list.pendingCount - done.length, resolvedCount: this.list.resolvedCount + done.length };
  }
}
