// Runs on Windows in CI: opens the real portable app and lets it post one voucher to a simulated Tally.
import type { ClientMessage, ServerMessage, TrackedPi, VoucherPayload } from "@tally-bridge/shared";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { MockTally } from "./mock-tally";

const local = process.env.LOCALAPPDATA!, data = join(local, "TallyBridge"), token = "smoke-test-token-0123456789";
// A folder with a space, as on many desktops.
const home = join(process.env.USERPROFILE!, "Desktop", "Tally tools"), exe = join(home, "TallyBridge.exe");
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const check = (ok: unknown, what: string) => { if (!ok) throw new Error(`Failed: ${what}`); console.log(`ok   ${what}`); };
const ps = (command: string) => execFileSync("powershell", ["-NoProfile", "-Command", command], { encoding: "utf8" }).trim();
const screenshot = (name: string) => ps(`Add-Type -A System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save("$pwd\\smoke\\${name}.png")`);

const payload: VoucherPayload = {
  key: "tb-smoke-1", company: { name: "Raymond Steel Centre" }, voucherType: "Sales", voucherKind: "sales", date: "2026-12-21", reference: "SMOKE/1", referenceDate: "2026-12-21", optional: true, narration: "",
  party: { ledger: "Shree Engineering & Co", mailingName: "Shree", address: ["Wada"], gstin: "", state: "Maharashtra", billWise: true }, placeOfSupply: "Maharashtra",
  items: [{ stockItem: 'MS Pipe 4" NB', description: "MS Pipe", qty: "18.3", unit: "Mtr", rate: "2850", amount: "52155.00", salesLedger: "Sales GST Interstate" }],
  ledgers: [{ ledger: "IGST Output", amount: "9387.90" }, { ledger: "Round Off", amount: "0.10" }], total: "61543.00", allowDuplicate: false,
};
const pi: TrackedPi = { id: "0b5c9f0e-6c0c-4c39-9d0a-0d9c7f1f0001", key: payload.key, piNumber: "SMOKE/1", fileName: "smoke.pdf", buyer: "Shree Engineering & Co", company: "Raymond Steel Centre", date: "2026-12-21", total: "61543.00", status: "posting", problem: null, voucherNumber: null, optional: false, postedAt: null };

mkdirSync("smoke", { recursive: true });
const tally = new MockTally(), tallyPort = await tally.listen();
const seen: ClientMessage[] = [];
const wss = new WebSocketServer({ port: 0, path: "/ws/connector" });
await new Promise((r) => wss.once("listening", r));
wss.on("connection", (ws, req) => {
  const say = (m: ServerMessage) => ws.send(JSON.stringify(m));
  if (req.headers.authorization !== `Bearer ${token}`) return ws.close();
  ws.on("message", (raw) => {
    const m = JSON.parse(raw.toString()) as ClientMessage; seen.push(m);
    if (m.t !== "hello") return;
    say({ t: "welcome", connectorName: "Smoke test" });
    say({ t: "pis", list: { pending: [pi, { ...pi, id: "0b5c9f0e-6c0c-4c39-9d0a-0d9c7f1f0002", key: "tb-smoke-2", piNumber: "SMOKE/2", status: "ready" }], resolved: [], pendingCount: 2, resolvedCount: 0 } });
    say({ t: "job", id: "job-1", job: { type: "post_voucher", payload } });
  });
});
const find = async <T extends ClientMessage["t"]>(t: T, from = 0) => {
  for (let i = 0; i < 240; i++) { const m = seen.slice(from).find((x) => x.t === t || (t === "result" && x.t === "error")); if (m) return m as Extract<ClientMessage, { t: T }>; await wait(250); }
  await Promise.resolve(screenshot("timeout")).catch(() => undefined);
  throw new Error(`The app never sent "${t}"`);
};

try {
  mkdirSync(home, { recursive: true }); copyFileSync("apps/connector/dist/portable/TallyBridge.exe", exe);
  // What a Windows shutdown leaves behind.
  const old = join(tmpdir(), "nsq1A2B.tmp"); mkdirSync(join(old, "app"), { recursive: true }); writeFileSync(join(old, "app", "TallyBridge.exe"), ""); utimesSync(old, new Date(0), new Date(0));
  const began = Date.now();
  const env = { ...process.env, TALLY_BRIDGE_SERVER: `http://localhost:${(wss.address() as { port: number }).port}`, TALLY_BRIDGE_TOKEN: token, TALLY_PORT: String(tallyPort) };
  const start = (e: NodeJS.ProcessEnv) => spawn(exe, [], { env: e, stdio: "ignore", detached: true }).unref();
  start(env);
  await wait(2500); screenshot("opening");
  check((await find("hello")).features?.includes("pis"), `connects and asks for the PI list, ${Math.round((Date.now() - began) / 1000)} seconds after the double-click`);
  const gstin = () => seen.some((m) => m.t === "status" && m.status.companies[0]?.gstin === "24ABCDE1234F1Z6");
  for (let i = 0; i < 80 && !gstin(); i++) await wait(250);
  check(gstin(), "reads the company's GSTIN from Tally");
  const r = await find("result");
  check(r.t === "result", `posts the voucher (${JSON.stringify(r)})`);
  check(tally.company().vouchers.length === 1, "one voucher in Tally");
  await wait(3000); screenshot("window");
  const saved = readFileSync(join(data, "config.json"), "utf8");
  check(saved.includes("sealedToken") && !saved.includes(token), "token is encrypted on disk");
  check(ps("(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').TallyBridge").startsWith(`"${exe}"`), "opens with Windows, from the file that was double-clicked");
  // The file that was clicked is only the launcher; the app itself runs from a folder called "app", with helpers started by --type.
  const processes = () => [JSON.parse(ps("ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'TallyBridge*' } | Select-Object ProcessId, ExecutablePath, CommandLine)")) as { ProcessId: number; ExecutablePath: string | null; CommandLine: string | null }[]].flat();
  const apps = () => processes().filter((p) => /\\app\\TallyBridge\.exe$/i.test(p.ExecutablePath ?? "") && !p.CommandLine?.includes("--type="));
  const first = apps().map((p) => p.ProcessId);
  // Each launch must unpack to its own folder: electron-builder needs "unpackDirName": true for that, whatever its documentation says.
  start(process.env); await wait(20_000);
  for (let i = 0; i < 20 && apps().length !== 1; i++) await wait(1000);
  const now = apps().map((p) => p.ProcessId);
  if (first.length !== 1 || String(now) !== String(first)) console.error(first, JSON.stringify(processes(), null, 1));
  check(first.length === 1 && String(now) === String(first), "a second click doesn't start a second copy");
  check(processes().filter((p) => p.ExecutablePath?.toLowerCase() === exe.toLowerCase()).length === 1, "the second click leaves nothing waiting");
  // Killed mid-life, as by a power cut; then opened with nothing but its own saved settings.
  ps("Stop-Process -Name TallyBridge -Force"); await wait(1000);
  const before = seen.length; start(process.env);
  await find("hello", before); await find("result", before);
  check(tally.company().vouchers.length === 1, "after a crash the same job makes no second voucher");
  check(!existsSync(old), "clears old temporary folders");
  check(existsSync(join(data, "journal.json")) && readdirSync(home).length === 1, "keeps its records apart from the file");
  ps("Stop-Process -Name TallyBridge -Force");
  process.exit(0);
} catch (e) {
  console.error(e);
  const logs = join(data, "logs");
  if (existsSync(logs)) console.error(ps(`Get-Content '${logs}\\*.log' -Tail 40`));
  process.exit(1);
}
