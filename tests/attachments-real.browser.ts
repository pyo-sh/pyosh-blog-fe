import { expect, test } from "@playwright/test";
import {
  appUrl,
  apiUrl,
  configureProxy,
  files,
  expectDecoded,
} from "./asset-test-helpers";

test("real Fastify: temporary upload → save transaction → permanent list/requery/decode; expired reference targeted recovery", async ({
  page,
  context,
}) => {
  page.on("pageerror", (error) => console.log("PAGEERROR", error.message));
  const title = `Real integration asset test ${Date.now()}`;
  await configureProxy(context);
  const login = await context.request.post(`${apiUrl}/auth/admin/login`, {
    data: { username: "admin.test", password: "Test12345!" },
  });
  expect(login.status()).toBe(200);
  const requests: Array<{ url: string; code: number }> = [];
  page.on("response", (response) => {
    if (
      response.url().includes("/assets") ||
      response.url().includes("/admin/posts")
    )
      requests.push({ url: response.url(), code: response.status() });
  });
  await page.goto("/manage/posts/new");
  await page.getByRole("textbox", { name: "제목", exact: true }).fill(title);
  await page.getByRole("button", { name: "카테고리", exact: true }).click();
  await page.getByRole("option", { name: "Real category" }).click();
  async function attach(prefix: string) {
    await page
      .getByRole("button", { name: "이미지 삽입", exact: true })
      .click();
    const response = page.waitForResponse(
      (response) =>
        response.url().endsWith("/assets/upload/temporary") &&
        response.request().method() === "POST",
    );
    await page
      .getByRole("dialog", { name: "이미지 삽입" })
      .locator('input[type="file"]')
      .setInputFiles(files(prefix, 1));
    const uploaded = await response;
    expect(uploaded.status()).toBe(201);
    return (await uploaded.json()).assets[0];
  }
  const first = await attach("real-first");
  expect(first.retentionStatus).toBe("temporary");
  const list = () =>
    context.request.get(`${apiUrl}/assets`).then((response) => response.json());
  expect((await list()).data).toHaveLength(0);
  await expectDecoded(page.locator(".markdown-content img"), 1);
  await expect
    .poll(() => page.locator('textarea[name="contentMd"]').inputValue())
    .toContain(first.url);
  // Real CSRF enforcement: missing token is rejected, normal uploader carries credentials/token.
  const noCsrf = await context.request.post(
    `${apiUrl}/assets/upload/temporary`,
    {
      multipart: {
        files: {
          name: "bad.png",
          mimeType: "image/png",
          buffer: files("bad", 1)[0].buffer,
        },
        metadata: JSON.stringify([{ attachmentId: crypto.randomUUID() }]),
      },
    },
  );
  expect(noCsrf.status()).toBe(403);
  const second = await attach("real-expired");
  await expect
    .poll(() => page.locator('textarea[name="contentMd"]').inputValue())
    .toContain(second.url);
  const expired = await context.request.post(`${apiUrl}/__test/expire-assets`);
  expect(expired.ok()).toBe(true);
  const saveError = page.waitForResponse(
    (response) =>
      response.url().endsWith("/admin/posts") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "저장", exact: true }).click();
  const rejected = await saveError;
  expect(rejected.status()).toBe(409);
  const error = await rejected.json();
  expect(error.code).toBe("ASSET_REFERENCE_UNAVAILABLE");
  expect(error.invalidReferences).toHaveLength(2);
  await expect(
    page.getByRole("textbox", { name: "제목", exact: true }),
  ).toHaveValue(title);
  // Recover only the server-listed references; preserve all other text.
  const alerts = page.getByRole("alert");
  const firstAlert = alerts.filter({ hasText: first.url });
  const replacementResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/assets/upload/temporary") &&
      response.request().method() === "POST",
  );
  await firstAlert.getByRole("button", { name: "이 이미지 다시 선택" }).click();
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles(files("replacement", 1));
  const replacement = (await (await replacementResponse).json()).assets[0];
  await alerts
    .filter({ hasText: second.url })
    .getByRole("button", { name: "이 참조 제거" })
    .click();
  await expect
    .poll(() => page.locator('textarea[name="contentMd"]').inputValue())
    .toContain(replacement.url);
  await page.getByRole("button", { name: "정보", exact: true }).click();
  const thumbnailResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/assets/upload/temporary") &&
      response.request().method() === "POST",
  );
  await page
    .locator('input[type="file"]')
    .last()
    .setInputFiles(files("real-thumbnail", 1));
  const thumbnail = (await (await thumbnailResponse).json()).assets[0];
  expect(thumbnail.retentionStatus).toBe("temporary");
  await expectDecoded(page.getByAltText("썸네일 미리보기"), 1);
  await page.getByRole("button", { name: "전체", exact: true }).first().click();
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/admin/posts") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "저장", exact: true }).click();
  const savedResponse = await saved;
  expect(savedResponse.status()).toBe(201);
  const post = (await savedResponse.json()).post;
  await expect(page).toHaveURL(/\/manage\/posts$/, { timeout: 15000 });
  const assets = (await list()).data;
  expect(assets).toHaveLength(2);
  expect(assets.map((asset: { id: number }) => asset.id)).toEqual(
    expect.arrayContaining([replacement.id, thumbnail.id]),
  );
  const detail = await context.request
    .get(`${apiUrl}/admin/posts/${post.id}`)
    .then((response) => response.json());
  expect(detail.post.thumbnailUrl).toBe(thumbnail.url);
  expect(detail.post.contentMd).toContain(replacement.url);
  expect(detail.post.contentMd).not.toContain(first.url);
  expect(detail.post.contentMd).not.toContain(second.url);
  await page.goto(`/manage/posts/${post.id}/edit`);
  await expectDecoded(
    page.locator(".markdown-content img[src*='/uploads/']"),
    1,
  );
  const published = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/admin/posts/${post.id}`) &&
      response.request().method() === "PATCH",
  );
  await page
    .locator("form")
    .getByRole("button", { name: "발행", exact: true })
    .last()
    .click();
  await page
    .getByRole("dialog", { name: "게시글 발행 확인" })
    .getByRole("button", { name: "발행", exact: true })
    .click();
  expect((await published).status()).toBe(200);
  await expect(page).toHaveURL(/\/manage\/posts$/, { timeout: 15000 });
  await page.goto(`/posts/${encodeURIComponent(post.slug)}`);
  await expectDecoded(
    page.locator(".markdown-content img[src*='/uploads/']"),
    1,
  );
  await expectDecoded(
    page.locator("article").getByAltText(title, { exact: true }),
    1,
  );
  expect(
    requests.filter(
      (request) =>
        request.url.endsWith("/assets/upload/temporary") &&
        request.code === 201,
    ),
  ).toHaveLength(4);
  expect(
    requests.filter((request) => request.url.endsWith("/assets/upload")),
  ).toHaveLength(0);
  expect(appUrl).toContain("127.0.0.1");
});
