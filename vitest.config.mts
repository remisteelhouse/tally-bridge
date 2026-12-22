import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["{packages,apps}/*/test/**/*.test.ts"], testTimeout: 20_000 }, resolve: { alias: { "@": new URL("./apps/web/src", import.meta.url).pathname } } });
