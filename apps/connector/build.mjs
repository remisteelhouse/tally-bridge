import { build } from "esbuild";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
const { version } = JSON.parse(await readFile("package.json", "utf8"));
await rm("dist", { recursive: true, force: true });
const common = { bundle: true, legalComments: "none", outdir: "dist/app" };
// Everything is bundled, so the packaged app carries no node_modules.
await Promise.all([
  build({ ...common, entryPoints: ["src/main.ts", "src/preload.ts"], platform: "node", target: "node24", format: "cjs", outExtension: { ".js": ".cjs" }, external: ["electron", "bufferutil", "utf-8-validate"] }),
  build({ ...common, entryPoints: ["src/window/window.ts"], platform: "browser", target: "chrome140", format: "esm" }),
  ...["index.html", "window.css"].map((f) => cp(`src/window/${f}`, `dist/app/${f}`)),
  ...["icon.png", "tray.png", "tray@2x.png"].map((f) => cp(`assets/${f}`, `dist/app/${f}`)),
]);
await writeFile("dist/app/package.json", JSON.stringify({ name: "tallybridge", productName: "TallyBridge", description: "Connects TallyPrime to the TallyBridge web app", author: "TallyBridge", version, main: "main.cjs" }));
