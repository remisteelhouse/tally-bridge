import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

export const VERSION = "1.0.0";
export const DATA_DIR = process.env.TALLY_BRIDGE_DATA
  ?? (process.platform === "win32" ? join(process.env.PROGRAMDATA ?? "C:\\ProgramData", "TallyBridge") : join(homedir(), ".tally-bridge"));
export const UI_PORT = Number(process.env.TALLY_BRIDGE_UI_PORT ?? 4010);

const configSchema = z.object({
  instanceId: z.string().default(() => randomUUID()),
  serverUrl: z.string().default(""),
  token: z.string().default(""),
  tallyHost: z.string().default("127.0.0.1"),
  tallyPort: z.number().int().min(1).max(65535).default(9000),
});
export type Config = z.infer<typeof configSchema>;

/** Written to a temp file and renamed, so a power cut can't leave half a file. */
export function writeAtomic(file: string, data: string) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600, flush: true });
  renameSync(tmp, file);
}

/** https://bridge.example.com → wss://bridge.example.com/ws/connector. Plain http only on this computer. */
export function socketUrl(serverUrl: string): string {
  const u = new URL(serverUrl);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && u.protocol !== "wss:" && !local) throw new Error("The web app address must start with https://");
  const secure = u.protocol === "https:" || u.protocol === "wss:";
  return `${secure ? "wss" : "ws"}://${u.host}/ws/connector`;
}

export class ConfigStore {
  private file: string;
  value: Config;
  constructor(dir = DATA_DIR) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "config.json");
    this.value = configSchema.parse(existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : {});
    this.save({});
  }
  save(patch: Partial<Config>) {
    this.value = configSchema.parse({ ...this.value, ...patch });
    writeAtomic(this.file, JSON.stringify(this.value, null, 2));
  }
}
