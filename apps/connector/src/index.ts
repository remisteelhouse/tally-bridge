import { Bridge } from "./bridge";
import { ConfigStore, VERSION } from "./config";
import { Journal } from "./journal";
import { log } from "./log";
import { startUi } from "./ui";

log.info(`TallyBridge connector ${VERSION} starting`);
const config = new ConfigStore();
// For unattended installs; the setup page does the same.
const { TALLY_BRIDGE_SERVER: serverUrl, TALLY_BRIDGE_TOKEN: token, TALLY_PORT: port } = process.env;
config.save({ ...(serverUrl ? { serverUrl } : {}), ...(token ? { token } : {}), ...(port ? { tallyPort: Number(port) } : {}) });
const bridge = new Bridge(config, new Journal());
const ui = startUi(bridge, config);
// Two copies on one computer would fight over Tally; the setup page's port doubles as the lock.
ui.on("error", (e: NodeJS.ErrnoException) => { if (e.code === "EADDRINUSE") { log.error("The connector is already running on this computer."); process.exit(1); } });
ui.on("listening", () => bridge.start());
const stop = async () => { log.info("Stopping"); ui.close(); await bridge.stop(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("unhandledRejection", (e) => log.error(`Unexpected: ${String(e)}`));
