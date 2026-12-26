import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import pkg from "../package.json";

export const VERSION = pkg.version;
export const DATA_DIR = process.env.TALLY_BRIDGE_DATA
  ?? (process.platform === "win32" ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "TallyBridge") : join(homedir(), ".tally-bridge"));

const configSchema = z.object({
  instanceId: z.string().default(() => randomUUID()),
  serverUrl: z.string().default(""),
  token: z.string().default(""),
  tallyHost: z.string().default("127.0.0.1"),
  tallyPort: z.number().int().min(1).max(65535).default(9000),
  /** Open with Windows. */
  autostart: z.boolean().default(true),
});
export type Config = z.infer<typeof configSchema>;

/** Written to a temp file and renamed, so a power cut can't leave half a file. */
export function writeAtomic(file: string, data: string) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600, flush: true });
  renameSync(tmp, file);
}

/** Reads a JSON file. A damaged one is set aside, so it can't stop the app from opening. */
export function readJson(file: string): unknown {
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, "utf8")); }
  catch { renameSync(file, `${file}.corrupt-${Date.now()}`); return null; }
}

/** Encrypts the token on disk. The app uses Windows' own protection, tied to the signed-in user. */
export type Vault = { seal(text: string): string; open(sealed: string): string };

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
  constructor(readonly dir = DATA_DIR, private vault?: Vault) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "config.json");
    const { sealedToken, ...raw } = (readJson(this.file) ?? {}) as Record<string, unknown>;
    // Copied from another computer or user it can't be opened; the token is then asked for again.
    if (typeof sealedToken === "string") try { raw.token = vault?.open(sealedToken) ?? ""; } catch { raw.token = ""; }
    const read = configSchema.safeParse(raw);
    this.value = read.success ? read.data : configSchema.parse({});
    this.save({});
  }
  save(patch: Partial<Config>) {
    this.value = configSchema.parse({ ...this.value, ...patch });
    const { token, ...rest } = this.value;
    writeAtomic(this.file, JSON.stringify(this.vault && token ? { ...rest, sealedToken: this.vault.seal(token) } : this.value, null, 2));
  }
}
