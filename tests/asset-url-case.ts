import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { middleware } from "../src/middleware";
import { fetchAssets, uploadAssets } from "../src/entities/asset/api";
import { serverFetch } from "../src/shared/api/client";
import {
  normalizeAssetUrl,
  normalizeOptionalAssetUrl,
  toCanonicalAssetUrl,
  isManagedAssetUrl,
} from "../src/shared/lib/asset-url";
import { renderMarkdown } from "../src/shared/lib/markdown";

const base = process.argv[2];
const canonical = "/uploads/sample.svg?size=1#image";
const display = `${base}${canonical}`;
assert.equal(normalizeAssetUrl(canonical), display);
assert.equal(normalizeAssetUrl(display), display);
assert.equal(toCanonicalAssetUrl(display), canonical);
assert.equal(normalizeOptionalAssetUrl(canonical), display);
assert.equal(normalizeOptionalAssetUrl(null), null);
assert.equal(isManagedAssetUrl(display), true);
for (const external of [
  "https://external.test/uploads/sample.svg",
  "//external.test/uploads/sample.svg",
  "blob:sample",
  "/other/uploads/sample.svg",
]) {
  assert.equal(normalizeAssetUrl(external), external);
  assert.equal(toCanonicalAssetUrl(external), external);
  assert.equal(isManagedAssetUrl(external), false);
}
for (const includeSourceLines of [false, true]) {
  const html = await renderMarkdown(`![image](${canonical})`, {
    includeSourceLines,
  });
  assert.ok(html.includes(`src="${display}"`), html);
}

const assets: { id: number; url: string }[] = [];
globalThis.fetch = async (input, init) => {
  if (input === "http://internal.test:5500/auth/me") {
    assert.equal(new Headers(init?.headers).get("cookie"), "sessionId=test");
    return Response.json({ type: "admin" });
  }
  if (input === "http://internal.test:5500/posts") {
    return Response.json({});
  }
  assert.equal(init?.credentials, "include");
  if (input === `${base}/auth/csrf-token`) {
    return Response.json({ token: "token" });
  }
  assert.equal(input, `${base}/assets?page=1&limit=20`);
  return Response.json({ data: assets });
};

class FakeXHR {
  upload = {};
  withCredentials = false;
  status = 201;
  responseText = "";
  onload?: () => void;

  open(method: string, url: string) {
    assert.equal(method, "POST");
    assert.equal(url, `${base}/assets/upload`);
  }
  setRequestHeader(name: string, value: string) {
    assert.equal(name, "x-csrf-token");
    assert.equal(value, "token");
  }
  send(data: FormData) {
    assert.equal(this.withCredentials, true);
    assert.equal(data.getAll("files").length, 1);
    assets.push({ id: 1, url: canonical });
    this.responseText = JSON.stringify({ assets });
    this.onload?.();
  }
}
globalThis.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;
const uploaded = await uploadAssets([
  new File(["image"], "sample.svg", { type: "image/svg+xml" }),
]);
assert.equal(uploaded[0].url, canonical);
const listed = await fetchAssets();
assert.equal(listed.data[0].url, display);
assert.equal(toCanonicalAssetUrl(listed.data[0].url), canonical);
await serverFetch("/posts");

const response = await middleware(
  new NextRequest("https://blog.example.test/manage/assets", {
    headers: { cookie: "sessionId=test" },
  }),
);
assert.equal(response.status, 200);
const connectSrc = response.headers
  .get("Content-Security-Policy-Report-Only")
  ?.split("; ")
  .find((directive) => directive.startsWith("connect-src"));
assert.equal(
  connectSrc,
  `connect-src 'self'${base.startsWith("http") ? ` ${base}/` : ""}${process.env.NODE_ENV === "development" ? " ws: wss:" : ""}`,
);
