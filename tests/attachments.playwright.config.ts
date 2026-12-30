import base from "./asset-url.playwright.config";
export default {
  ...base,
  outputDir: "../coverage/attachments",
  testMatch: "attachments.browser.ts",
};
