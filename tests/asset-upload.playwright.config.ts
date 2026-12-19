import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const apiUrl = "http://127.0.0.1:6212";

export default defineConfig({
  outputDir: "../coverage/asset-upload",
  testMatch: "asset-upload.browser.ts",
  timeout: 120_000,
  use: {
    baseURL: "http://127.0.0.1:6211",
    viewport: { width: 1440, height: 900 },
    actionTimeout: 10_000,
    navigationTimeout: 30_000,
    channel: process.env.PLAYWRIGHT_CHANNEL,
  },
  webServer: {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    command: "pnpm exec next dev --hostname 127.0.0.1 --port 6211",
    port: 6211,
    timeout: 120_000,
    env: {
      // Each run gets its own server fetch cache keys.
      API_URL: `${apiUrl}/run-${Date.now()}`,
      NEXT_PUBLIC_API_URL:
        process.env.ASSET_TEST_SAME_ORIGIN === "1" ? "" : apiUrl,
    },
  },
});
