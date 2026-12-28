import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, safeStorage, shell, Tray } from "electron";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import tls from "node:tls";
import { z } from "zod";
import { settingsSchema, type AppState } from "./api";
import { Bridge } from "./bridge";
import { ConfigStore, DATA_DIR, socketUrl, VERSION, type Vault } from "./config";
import { Journal } from "./journal";
import { log, LOG_DIR, recent, watchers } from "./log";

app.setName("TallyBridge");
app.setAppUserModelId("in.tallybridge.connector");
app.setPath("userData", DATA_DIR);
app.setPath("sessionData", join(DATA_DIR, "browser"));

const asset = (name: string) => join(__dirname, name);
let win: BrowserWindow | null = null, quitting = false;

// Two copies on one computer would fight over Tally: a second click brings the first one forward.
if (!app.requestSingleInstanceLock()) app.exit(0);
else {
  app.on("second-instance", () => show());
  void app.whenReady().then(run).catch((e) => { log.error(`Couldn't start: ${String(e)}`); dialog.showErrorBox("TallyBridge couldn't start", String(e)); app.exit(1); });
}
process.on("unhandledRejection", (e) => log.error(`Unexpected: ${String(e)}`));
process.on("uncaughtException", (e) => log.error(`Unexpected: ${e.stack ?? String(e)}`));

/** The portable app unpacks itself into a new temp folder each time. Windows shutting down leaves that folder behind; this clears old ones. */
function clearLeftovers() {
  if (!app.isPackaged || !process.env.PORTABLE_EXECUTABLE_FILE) return;
  const temp = app.getPath("temp"), mine = dirname(app.getPath("exe")).toLowerCase();
  for (const d of readdirSync(temp)) {
    const dir = join(temp, d), unpacked = join(dir, "app");
    try {
      // Young ones may be a second click that is still unpacking.
      if (/^ns\w+\.tmp$/i.test(d) && unpacked.toLowerCase() !== mine && existsSync(join(unpacked, "TallyBridge.exe")) && Date.now() - statSync(dir).mtimeMs > 3600_000) { rmSync(dir, { recursive: true, force: true }); log.info("Cleared an old temporary folder"); }
    } catch { /* still in use, or not ours to delete */ }
  }
}

function show() {
  if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
}

function run() {
  log.info(`TallyBridge ${VERSION} starting`);
  // Antivirus programs that check https traffic add their certificate to Windows, not to Node.
  try { tls.setDefaultCACertificates([...tls.getCACertificates("default"), ...tls.getCACertificates("system")]); }
  catch (e) { log.warn(`Windows' certificates couldn't be read: ${String(e)}`); }

  const vault: Vault | undefined = safeStorage.isEncryptionAvailable()
    ? { seal: (t) => safeStorage.encryptString(t).toString("base64"), open: (s) => safeStorage.decryptString(Buffer.from(s, "base64")) } : undefined;
  const config = new ConfigStore(DATA_DIR, vault);
  // For setting up without the window.
  const { TALLY_BRIDGE_SERVER: serverUrl, TALLY_BRIDGE_TOKEN: token, TALLY_PORT: port } = process.env;
  config.save({ ...(serverUrl ? { serverUrl } : {}), ...(token ? { token } : {}), ...(port ? { tallyPort: Number(port) } : {}) });
  const bridge = new Bridge(config, new Journal());

  const autostart = () => { if (app.isPackaged && process.platform === "win32") {
    // The file that was double-clicked, not the copy unpacked in the temp folder. Written again on every start, so moving the file is fine.
    app.setLoginItemSettings({ openAtLogin: config.value.autostart, name: "TallyBridge", path: process.env.PORTABLE_EXECUTABLE_FILE ?? process.execPath, args: ["--hidden"] });
  } };
  autostart();

  const state = (): AppState => {
    const { serverUrl, token, tallyHost, tallyPort, autostart } = config.value;
    return { version: VERSION, link: bridge.link, tally: bridge.status, pis: bridge.pis.view(), pisUpdatedAt: bridge.pis.updatedAt,
      config: { serverUrl, tallyHost, tallyPort, autostart, hasToken: !!token }, log: recent.slice(-100).reverse() };
  };

  Menu.setApplicationMenu(null);
  win = new BrowserWindow({ width: 1080, height: 720, minWidth: 720, minHeight: 480, show: false, backgroundColor: "#f4f7fb", title: "TallyBridge", icon: asset("icon.png"),
    webPreferences: { preload: asset("preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.session.setPermissionRequestHandler((_w, _p, done) => done(false));
  win.once("ready-to-show", () => { if (!process.argv.includes("--hidden")) show(); });

  const tray = new Tray(nativeImage.createFromPath(asset("tray.png")));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open TallyBridge", click: show }, { type: "separator" }, { label: "Quit", click: () => app.quit() },
  ]));
  tray.on("click", show);

  // Closing the window leaves the connection running, or postings would wait without anyone noticing.
  let told = false;
  win.on("close", (e) => {
    if (quitting) return;
    e.preventDefault(); win?.hide();
    if (!told && Notification.isSupported()) new Notification({ title: "TallyBridge is still running", body: "It keeps posting to Tally. To stop it, right-click its icon near the clock and choose Quit." }).show();
    told = true;
  });

  let pending: NodeJS.Timeout | undefined;
  const push = () => {
    pending ??= setTimeout(() => {
      pending = undefined;
      const s = state();
      tray.setToolTip(s.link.state === "online" ? `TallyBridge: ${s.pis.pendingCount} pending` : "TallyBridge: not connected to the web app");
      if (win && !win.isDestroyed()) win.webContents.send("state", s);
    }, 100);
  };
  bridge.onChange = push; watchers.add(push);

  const handle = (name: string, fn: (arg: unknown) => unknown) => ipcMain.handle(name, (e, arg) => {
    if (e.sender !== win?.webContents) throw new Error("Not allowed");
    return fn(arg);
  });
  const webPage = (path: string) => { if (config.value.serverUrl) { socketUrl(config.value.serverUrl); return shell.openExternal(new URL(path, config.value.serverUrl).href); } };
  handle("state", state);
  handle("open-pi", (id) => webPage(`/invoices/${z.uuid().parse(id)}`));
  handle("open-web", () => webPage("/"));
  handle("open-logs", () => shell.openPath(LOG_DIR));
  handle("save", async (raw) => {
    const p = settingsSchema.safeParse(raw);
    if (!p.success) return "Fill in every field. The port is a number, normally 9000.";
    try { socketUrl(p.data.serverUrl); } catch (e) { return e instanceof Error && e.message.startsWith("The web app") ? e.message : "The web app address isn't valid."; }
    const { token, ...rest } = p.data;
    if (!token && !config.value.token) return "Paste the token from Connectors in the web app.";
    if (new URL(rest.serverUrl).host !== (config.value.serverUrl && new URL(config.value.serverUrl).host)) bridge.pis.clear();
    config.save({ ...rest, ...(token ? { token } : {}) });
    autostart();
    log.info("Settings saved");
    bridge.reconnect();
    await bridge.refreshStatus();
    push();
    return null;
  });

  powerMonitor.on("resume", () => { log.info("Computer woke up"); bridge.reconnect(); });
  app.on("before-quit", (e) => {
    if (quitting) return;
    // A voucher on its way to Tally is allowed to finish.
    e.preventDefault(); quitting = true; win?.hide();
    log.info("Stopping");
    void bridge.stop().finally(() => app.quit());
  });

  void win.loadFile(asset("index.html"));
  bridge.start(); push();
  setTimeout(clearLeftovers, 5000);
}
