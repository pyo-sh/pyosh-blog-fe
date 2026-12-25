import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
const apiUrl = "http://127.0.0.1:6212";
export default defineConfig({
  outputDir: "../coverage/attachments-real",
  testMatch: "attachments-real.browser.ts",
  timeout: 120_000,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:6211",
    timezoneId: "Asia/Seoul",
    viewport: { width: 1440, height: 900 },
    actionTimeout: 15_000,
    channel: process.env.PLAYWRIGHT_CHANNEL,
  },
  webServer: [
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      command: "node tests/real-asset-server.cjs",
      gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
      port: 6212,
      timeout: 120_000,
    },
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      command: "pnpm exec next dev --hostname 127.0.0.1 --port 6211",
      port: 6211,
      timeout: 120_000,
      env: {
        API_URL: apiUrl,
        NEXT_PUBLIC_API_URL: process.env.ASSET_TEST_PROXY_PREFIX ?? apiUrl,
      },
    },
  ],
});
