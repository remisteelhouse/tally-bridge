import { appendFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./config";

type Level = "info" | "warn" | "error";
export type Entry = { at: string; level: Level; msg: string };
export const recent: Entry[] = [];
/** Called for every entry, so the window can show it. */
export const watchers = new Set<() => void>();
export const LOG_DIR = join(DATA_DIR, "logs");
const KEEP_DAYS = 30;
let lastDay = "";

function write(level: Level, msg: string, extra?: Record<string, unknown>) {
  const at = new Date().toISOString();
  recent.push({ at, level, msg });
  if (recent.length > 200) recent.shift();
  for (const w of watchers) w();
  const line = JSON.stringify({ at, level, msg, ...extra });
  if (!process.env.VITEST) console.log(line);
  try {
    const day = at.slice(0, 10);
    if (day !== lastDay) {
      mkdirSync(LOG_DIR, { recursive: true });
      for (const f of readdirSync(LOG_DIR).sort().slice(0, -KEEP_DAYS)) rmSync(join(LOG_DIR, f), { force: true });
      lastDay = day;
    }
    appendFileSync(join(LOG_DIR, `connector-${day}.log`), `${line}\n`);
  } catch { /* a full disk must not stop posting */ }
}
export const log = {
  info: (m: string, x?: Record<string, unknown>) => write("info", m, x),
  warn: (m: string, x?: Record<string, unknown>) => write("warn", m, x),
  error: (m: string, x?: Record<string, unknown>) => write("error", m, x),
};
