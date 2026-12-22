import { appendFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./config";

type Level = "info" | "warn" | "error";
export type Entry = { at: string; level: Level; msg: string };
export const recent: Entry[] = [];
const dir = join(DATA_DIR, "logs");
const KEEP_DAYS = 30;
let lastDay = "";

function write(level: Level, msg: string, extra?: Record<string, unknown>) {
  const at = new Date().toISOString();
  recent.push({ at, level, msg });
  if (recent.length > 200) recent.shift();
  const line = JSON.stringify({ at, level, msg, ...extra });
  if (!process.env.VITEST) console.log(line);
  try {
    const day = at.slice(0, 10);
    if (day !== lastDay) {
      mkdirSync(dir, { recursive: true });
      for (const f of readdirSync(dir).sort().slice(0, -KEEP_DAYS)) rmSync(join(dir, f), { force: true });
      lastDay = day;
    }
    appendFileSync(join(dir, `connector-${day}.log`), `${line}\n`);
  } catch { /* a full disk must not stop posting */ }
}
export const log = {
  info: (m: string, x?: Record<string, unknown>) => write("info", m, x),
  warn: (m: string, x?: Record<string, unknown>) => write("warn", m, x),
  error: (m: string, x?: Record<string, unknown>) => write("error", m, x),
};
