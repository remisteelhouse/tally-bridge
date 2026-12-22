import { build } from "esbuild";
import { cp, rm } from "node:fs/promises";
await rm("dist", { recursive: true, force: true });
// One self-contained file: the Tally PC needs Node.js and nothing else.
await build({ entryPoints: ["src/index.ts"], outfile: "dist/connector.cjs", bundle: true, platform: "node", target: "node22", format: "cjs", legalComments: "none", external: ["bufferutil", "utf-8-validate"] });
await cp("windows", "dist", { recursive: true });
console.log("Built dist/ — copy this folder to the Tally computer.");
