import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

export default defineConfig({
  outputDir: "../coverage/scroll-sync",
  testMatch: "scroll-sync.browser.ts",
  timeout: 60_000,
  use: {
    baseURL: "http://localhost:6106",
    viewport: { width: 1440, height: 900 },
    channel: process.env.PLAYWRIGHT_CHANNEL,
  },
  webServer: {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    command: "pnpm exec storybook dev --ci --no-open --port 6106",
    url: "http://localhost:6106/iframe.html",
    timeout: 180_000,
    reuseExistingServer: !process.env.CI,
  },
});
