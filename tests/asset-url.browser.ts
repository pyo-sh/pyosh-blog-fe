import { expect, test } from "@playwright/test";
import {
  mockApi,
  configureProxy,
  files,
  expectDecoded,
  appUrl,
  imageBase,
  category,
} from "./asset-test-helpers";

test("editor and asset uploads resolve and decode canonical URLs after requery", async ({
  page,
  context,
  browser,
}) => {
  const api = mockApi();
  await new Promise<void>((resolve, reject) =>
    api.server.listen(6212, "127.0.0.1", resolve).once("error", reject),
  );
  try {
    await configureProxy(context);
    await context.addCookies([
      { name: "sessionId", value: "test", url: appUrl },
    ]);
    await page.goto("/manage/posts/new");
    await page
      .getByRole("textbox", { name: "제목", exact: true })
      .fill("Asset test");
    await page.getByRole("button", { name: "카테고리", exact: true }).click();
    await page.getByRole("option", { name: category.name }).click();
    await page
      .getByRole("button", { name: "이미지 삽입", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "이미지 삽입" })
      .getByLabel("기기에서 본문에 추가")
      .setInputFiles(files("editor", 1));
    const previewImages = page.locator(".markdown-content img");
    await expectDecoded(previewImages, 1);
    await expect(previewImages.first()).toHaveAttribute(
      "src",
      `${imageBase}/uploads/editor-0.png`,
    );
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
    await expect(page).toHaveURL(/\/manage\/posts$/);
    expect(api.calls).toEqual([["editor-0.png"]]);
    expect(api.posts[0].contentMd).toContain("(/uploads/editor-0.png)");
    await page.goto("/manage/posts/1/edit");
    await expectDecoded(previewImages, 1);
    await expect(previewImages.first()).toHaveAttribute(
      "src",
      `${imageBase}/uploads/editor-0.png`,
    );
    await page
      .getByRole("button", { name: "에셋 갤러리", exact: true })
      .click();
    const picker = page.getByRole("dialog", { name: "에셋 선택" });
    await picker.getByRole("button", { name: /editor-0.png/ }).click();
    await picker.getByRole("button", { name: "선택", exact: true }).click();
    await expectDecoded(page.getByAltText("썸네일 미리보기"), 1);
    await page
      .locator("form")
      .getByRole("button", { name: "발행", exact: true })
      .last()
      .click();
    await page
      .getByRole("dialog", { name: "게시글 발행 확인" })
      .getByRole("button", { name: "발행", exact: true })
      .click();
    await expect.poll(() => api.posts[0].status).toBe("published");
    expect(api.posts[0].thumbnailUrl).toBe("/uploads/editor-0.png");
    await expect(page).toHaveURL(/\/manage\/posts$/);
    await page.goto("/posts/asset-test");
    await expectDecoded(previewImages, 1);
    await expect(previewImages.first()).toHaveAttribute(
      "src",
      `${imageBase}/uploads/editor-0.png`,
    );
    expect(api.postReads).toBeGreaterThanOrEqual(2);
    await expectDecoded(
      page.locator("article").getByAltText("Asset test", { exact: true }),
      1,
    );
    await expect(
      page.locator("article").getByAltText("Asset test", { exact: true }),
    ).toHaveAttribute("src", `${imageBase}/uploads/editor-0.png`);

    // A missing GET after a successful POST does not change the saved Markdown.
    const savedContent = api.posts[0].contentMd;
    api.setMissingImage("/uploads/editor-0.png");
    const freshContext = await browser.newContext();
    try {
      await configureProxy(freshContext);
      const freshPage = await freshContext.newPage();
      await freshPage.goto(`${appUrl}/posts/asset-test`);
      const missing = freshPage.locator(".markdown-content img").first();
      await missing.evaluate((image: HTMLImageElement) => {
        image.loading = "eager";
      });
      await expect
        .poll(() => api.failedImageGets)
        .toContain("/uploads/editor-0.png");
      await expect
        .poll(() =>
          missing.evaluate(
            (image: HTMLImageElement) =>
              image.complete && image.naturalWidth === 0,
          ),
        )
        .toBe(true);
    } finally {
      await freshContext.close();
    }
    expect(api.posts[0].contentMd).toBe(savedContent);
    expect(api.calls).toHaveLength(1);
    api.setMissingImage();

    await page.goto("/manage/assets");
    const uploadToggle = page.getByRole("button", {
      name: "업로드",
      exact: true,
    });
    const uploadPanelId = await uploadToggle.getAttribute("aria-controls");
    expect(uploadPanelId).toBeTruthy();
    await uploadToggle.click();
    const uploadPanel = page.locator(`[id="${uploadPanelId}"]`);
    const uploadInput = uploadPanel.locator('input[type="file"]');
    const submitUpload = uploadPanel.getByRole("button", {
      name: "업로드",
      exact: true,
    });
    await uploadInput.setInputFiles(files("asset", 5));
    await submitUpload.click();
    await expect.poll(() => api.assets.length).toBe(6);
    expect(api.calls.map((batch) => batch.length)).toEqual([1, 5]);
    expect(api.metadata[1]).toHaveLength(5);
    await expectDecoded(page.locator(`img[src^="${imageBase}/uploads/"]`), 6);
    api.failUpload();
    await uploadInput.setInputFiles(files("failed", 1));
    await submitUpload.click();
    await expect(
      uploadPanel.getByText("Test upload failed", { exact: true }),
    ).toBeVisible();
    expect(api.calls.map((batch) => batch.length)).toEqual([1, 5, 1]);
    expect(api.assets).toHaveLength(6);
    expect(api.failedImageGets).not.toContain("/uploads/failed-0.png");
  } finally {
    await new Promise<void>((resolve) => api.server.close(() => resolve()));
  }
});
