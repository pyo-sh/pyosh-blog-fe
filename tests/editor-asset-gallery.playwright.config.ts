import base from "./attachments-hydration.playwright.config";

export default {
  ...base,
  testMatch: "editor-asset-gallery.browser.ts",
  outputDir: "../coverage/editor-asset-gallery",
};
