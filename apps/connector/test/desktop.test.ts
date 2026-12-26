import type { PiList, TrackedPi } from "@tally-bridge/shared";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { ConfigStore, type Vault } from "../src/config";
import { Journal } from "../src/journal";
import { PiStore } from "../src/pis";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "tb-")); });
const pi = (over: Partial<TrackedPi> = {}): TrackedPi => ({ id: "a", key: "tb-a-1", piNumber: "PI/1", fileName: "1.pdf", buyer: "Shree", company: "Raymond", date: "2026-12-21", total: "100.00", status: "ready", problem: null, voucherNumber: null, optional: false, postedAt: null, ...over });
const list = (pending: TrackedPi[], resolved: TrackedPi[] = []): PiList => ({ pending, resolved, pendingCount: pending.length, resolvedCount: resolved.length });
const result = { guid: "g", masterId: "1", voucherNumber: "7", date: "2026-12-21", verified: true, recovered: false, optional: true, warnings: [] };

describe("tracking PIs", () => {
  it("still knows the list after a restart", () => {
    new PiStore(dir, new Journal(dir)).save(list([pi()]));
    const again = new PiStore(dir, new Journal(dir));
    expect(again.view()).toEqual(list([pi()]));
    expect(again.updatedAt).not.toBeNull();
  });
  it("counts a voucher as resolved before the web app has heard of it", () => {
    const j = new Journal(dir), s = new PiStore(dir, j);
    s.save(list([pi({ status: "posting" }), pi({ id: "b", key: "tb-b-1" })]));
    j.start("tb-a-1", []);
    expect(s.view().pendingCount).toBe(2);
    j.finish("tb-a-1", result);
    expect(s.view()).toMatchObject({ pendingCount: 1, resolvedCount: 1, pending: [{ id: "b" }], resolved: [{ id: "a", status: "posted", voucherNumber: "7", optional: true }] });
  });
  it("shows a reopened PI as pending again", () => {
    const j = new Journal(dir), s = new PiStore(dir, j);
    j.finish("tb-a-1", result);
    s.save(list([pi({ key: "tb-a-2" })]));
    expect(s.view()).toMatchObject({ pendingCount: 1, resolvedCount: 0 });
  });
  it("starts empty when its file is damaged", () => {
    writeFileSync(join(dir, "pis.json"), '{"list":{"pend');
    expect(new PiStore(dir, new Journal(dir)).view()).toEqual(list([]));
  });
});

describe("settings", () => {
  const vault = (key: string): Vault => ({ seal: (t) => Buffer.from(key + t).toString("base64"), open: (s) => { const t = Buffer.from(s, "base64").toString(); if (!t.startsWith(key)) throw new Error("wrong user"); return t.slice(key.length); } });
  it("never writes the token in the clear, and asks again when it can't be opened", () => {
    new ConfigStore(dir, vault("me")).save({ serverUrl: "https://x.example", token: "secret-token" });
    expect(readFileSync(join(dir, "config.json"), "utf8")).not.toContain("secret-token");
    expect(new ConfigStore(dir, vault("me")).value.token).toBe("secret-token");
    expect(new ConfigStore(dir, vault("someone else")).value).toMatchObject({ token: "", serverUrl: "https://x.example" });
  });
  it("opens with a damaged settings file and keeps a copy of it", () => {
    writeFileSync(join(dir, "config.json"), "{oops");
    expect(new ConfigStore(dir).value.tallyPort).toBe(9000);
    expect(readdirSync(dir).some((f) => f.startsWith("config.json.corrupt-"))).toBe(true);
  });
});
