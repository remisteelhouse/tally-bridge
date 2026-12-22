import { build } from "esbuild";
await build({ entryPoints: ["src/server/index.ts"], outfile: "dist/server.mjs", bundle: true, platform: "node", target: "node22", format: "esm", tsconfig: "tsconfig.json",
  // Our own code is bundled; packages stay in node_modules, shared with Next.
  external: ["next", "pg", "ws", "drizzle-orm", "drizzle-orm/*", "unpdf", "zod", "decimal.js"] });
