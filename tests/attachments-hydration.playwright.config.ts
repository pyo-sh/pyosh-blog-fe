import base from "./asset-url.playwright.config";
export default {
  ...base,
  testMatch: "attachments-hydration.browser.ts",
  outputDir: "../coverage/attachments-hydration",
  webServer: {
    ...base.webServer,
    command:
      "pnpm exec storybook dev --ci --no-open --host 127.0.0.1 --port 6211",
    url: "http://127.0.0.1:6211/iframe.html",
    port: undefined,
    timeout: 180_000,
    reuseExistingServer: !process.env.CI,
  },
};
