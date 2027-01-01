import { expect, test, type Locator, type Page } from "@playwright/test";
import { files } from "./asset-test-helpers";

function story(
  page: Page,
  variant: "browse" | "retry" | "shared-management" | "mobile",
) {
  return page.goto(
    `/iframe.html?id=features-posteditor-asset-library--${variant}&viewMode=story`,
  );
}

function button(scope: Page | Locator, name: string) {
  return scope.getByRole("button", { name, exact: true });
}

function gallery(page: Page) {
  return page.getByRole("dialog", { name: "이미지 삽입", exact: true });
}

function tile(scope: Page | Locator, filename: string) {
  return scope.getByRole("article").filter({
    hasText: filename,
  });
}

function card(scope: Page | Locator, filename: string) {
  return tile(scope, filename).getByRole("button").first();
}

function search(scope: Page | Locator) {
  return scope.getByPlaceholder("별명 또는 파일명 검색");
}

function source(page: Page) {
  return page.locator('textarea[name="contentMd"]');
}

function bodyLock(page: Page) {
  return page.evaluate(() => getComputedStyle(document.body).overflowY);
}

async function category(scope: Page | Locator, label: string, name: string) {
  await button(scope, label).click();
  await scope.getByRole("option", { name, exact: true }).click();
}

async function confirmDeletion(page: Page, dialog: Locator) {
  await expect(
    page.getByRole("heading", { name: "이 에셋을 삭제할까요?" }),
  ).toBeVisible();
  await expect.poll(() => bodyLock(page)).toBe("hidden");
  const confirmation = page.getByRole("dialog", { name: "에셋 삭제 확인" });
  await page.keyboard.press("Shift+Tab");
  await expect(button(confirmation, "삭제")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("heading", { name: "이 에셋을 삭제할까요?" }),
  ).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect.poll(() => bodyLock(page)).toBe("hidden");
  await expect(button(dialog, "삭제")).toBeFocused();
}

test("browse a second page, apply and reset an empty filter, and recover from a failed read", async ({
  page,
}) => {
  await story(page, "browse");
  const dialog = gallery(page);
  await expect(card(dialog, "gallery-01.png")).toBeVisible();
  await button(dialog, "Page 2").click();
  await expect(card(dialog, "gallery-24.png")).toBeVisible();
  await expect(card(dialog, "gallery-01.png")).toHaveCount(0);
  await category(dialog, "카테고리 필터", "보관함");
  await expect(
    dialog.getByText("검색 조건에 맞는 에셋이 없습니다.", { exact: true }),
  ).toBeVisible();
  await button(dialog, "필터 초기화").click();
  await expect(card(dialog, "gallery-01.png")).toBeVisible();

  await story(page, "retry");
  await expect(
    dialog.getByText("에셋 목록을 불러오지 못했습니다."),
  ).toBeVisible();
  await button(dialog, "다시 시도").click();
  await expect(card(dialog, "gallery-01.png")).toBeVisible();
});

test("management uploads, metadata edits and delete confirmation share the management page list", async ({
  page,
}) => {
  await story(page, "shared-management");
  const original = await source(page).inputValue();
  await button(page, "이미지 삽입").click();
  const dialog = gallery(page);
  await expect(card(dialog, "gallery-01.png")).toBeVisible();

  const toggleUpload = button(dialog, "업로드").and(
    dialog.locator("button[aria-pressed]"),
  );
  await toggleUpload.click();
  const uploadId = await toggleUpload.getAttribute("aria-controls");
  expect(uploadId).toBeTruthy();
  const upload = dialog.locator(`[id="${uploadId}"]`);
  const fileChooser = page.waitForEvent("filechooser");
  await button(upload, "파일 선택").click();
  await (await fileChooser).setFiles(files("management-upload", 1));
  const uploadResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/assets/upload" &&
      response.request().method() === "POST",
  );
  await button(upload, "업로드").click();
  expect((await uploadResponse).status()).toBe(201);
  const uploaded = card(dialog, "management-upload-0.png");
  await expect(uploaded).toBeVisible();
  await expect(source(page)).toHaveValue(original);

  await uploaded.click();
  const detail = dialog.getByRole("region", { name: "에셋 상세" });
  await expect(detail).toBeVisible();
  await detail
    .getByRole("textbox", { name: "별명" })
    .fill("편집기에서 바꾼 별명");
  await category(detail, "카테고리", "작업 사진");
  await button(detail, "저장").click();
  const updatedTile = tile(dialog, "management-upload-0.png");
  await expect(updatedTile).toContainText("편집기에서 바꾼 별명");
  await expect(updatedTile).toContainText("작업 사진");
  await button(detail, "에셋 상세 닫기").click();

  await button(upload, "카테고리 관리").click();
  const manager = page.getByRole("dialog", { name: "에셋 카테고리 관리" });
  await manager
    .getByRole("textbox", { name: "작업 사진 이름" })
    .fill("작업 기록");
  await button(manager, "저장").and(manager.locator("button:enabled")).click();
  await expect(
    manager.getByRole("textbox", { name: "작업 기록 이름" }),
  ).toBeEnabled();
  await button(manager, "카테고리 관리 닫기").click();
  await expect(updatedTile).toContainText("작업 기록");

  const originalAsset = card(dialog, "gallery-01.png");
  await originalAsset.click();
  await button(detail, "삭제").click();
  await confirmDeletion(page, dialog);
  await expect(originalAsset).toBeVisible();
  await button(detail, "삭제").click();
  const removed = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/assets/1" &&
      response.request().method() === "DELETE",
  );
  await button(page, "삭제").click();
  expect((await removed).status()).toBe(204);
  await expect(dialog).toBeVisible();
  await expect(originalAsset).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".cm-content")).toBeFocused();
  await expect.poll(() => bodyLock(page)).not.toBe("hidden");
  await expect(source(page)).toHaveValue(original);

  await button(page, "에셋 관리 화면 보기").click();
  const managedAsset = tile(page, "management-upload-0.png");
  await expect(managedAsset).toContainText("편집기에서 바꾼 별명");
  await expect(managedAsset).toContainText("작업 기록");
  await expect(card(page, "gallery-01.png")).toHaveCount(0);
});

test("nested gallery screens and re-entry preserve a pending attachment and the insertion cursor", async ({
  page,
}) => {
  await story(page, "shared-management");
  await expect(page.locator(".cm-content")).toBeVisible();
  expect(
    await page.evaluate(
      async () =>
        (await fetch("/__storybook/hold-upload", { method: "POST" })).status,
    ),
  ).toBe(204);
  const editor = page.locator(".cm-content");
  await editor.click();
  await editor.press("ControlOrMeta+a");
  const draft = "before\n\nafter\n\n";
  await page.keyboard.insertText(draft);
  await button(page, "이미지 삽입").click();

  const dialog = gallery(page);
  await dialog
    .getByLabel("기기에서 본문에 추가")
    .setInputFiles(files("pending", 1));
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".cm-pending-attachment")).toHaveCount(1);
  await expect(source(page)).toHaveValue(draft);
  const pending = page.locator("[data-attachment-id]").filter({
    hasText: "pending-0 · 전송 중",
  });
  await expect(pending).toBeVisible();

  await editor.getByText("after", { exact: true }).click();
  await editor.press("Home");
  await button(page, "이미지 삽입").click();
  await button(dialog, "업로드").click();
  await button(dialog, "카테고리 관리").click();
  await expect(
    page.getByRole("heading", { name: "에셋 카테고리 관리" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("heading", { name: "에셋 카테고리 관리" }),
  ).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(button(dialog, "카테고리 관리")).toBeFocused();
  await expect.poll(() => bodyLock(page)).toBe("hidden");

  await category(dialog, "카테고리 필터", "작업 사진");
  await search(dialog).fill("gallery-24.png");
  await expect(card(dialog, "gallery-24.png")).toBeVisible();
  await expect(card(dialog, "pending-0.png")).toHaveCount(0);
  await expect(source(page)).toHaveValue(draft);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(editor).toBeFocused();

  await button(page, "이미지 삽입").click();
  await search(dialog).fill("gallery-24.png");
  await card(dialog, "gallery-24.png").click();
  await expect(source(page)).toHaveValue(draft);
  await button(dialog, "본문에 삽입").click();
  await expect(dialog).toHaveCount(0);
  await expect(editor).toBeFocused();
  const appended = draft.replace(
    "after",
    "![gallery-24](/uploads/gallery-24.png)after",
  );
  await expect(source(page)).toHaveValue(appended);
  await expect(page.locator(".cm-pending-attachment")).toHaveCount(1);
  await expect(pending).toBeVisible();

  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (await fetch("/__storybook/release-upload", { method: "POST" }))
            .status,
      ),
    )
    .toBe(204);
  await expect(source(page)).toHaveValue(
    appended + "![pending-0](/uploads/pending-0.png)",
  );

  await button(page, "에셋 관리 화면 보기").click();
  await search(page).fill("pending-0.png");
  await expect(
    page.getByText("검색 조건에 맞는 에셋이 없습니다.", { exact: true }),
  ).toBeVisible();
});

test("long press and Shift-click select a range, then a bulk category change refreshes the gallery", async ({
  page,
}) => {
  await story(page, "browse");
  const dialog = gallery(page);
  await card(dialog, "gallery-01.png").click({ delay: 650 });
  await expect(dialog.getByText("선택됨 1개", { exact: true })).toBeVisible();
  await card(dialog, "gallery-03.png").click({ modifiers: ["Shift"] });
  await expect(dialog.getByText("선택됨 3개", { exact: true })).toBeVisible();
  await expect(button(dialog, "본문에 삽입")).toBeDisabled();
  await button(dialog, "전체 선택").click();
  await expect(dialog.getByText("선택됨 18개", { exact: true })).toBeVisible();
  await button(dialog, "전체 해제").click();
  await expect(dialog.getByText("선택됨 0개", { exact: true })).toBeVisible();

  await card(dialog, "gallery-01.png").click();
  await card(dialog, "gallery-03.png").click({ modifiers: ["Shift"] });
  await category(dialog, "선택 에셋 카테고리", "보관함");
  await button(dialog, "카테고리 적용").click();
  await expect(tile(dialog, "gallery-02.png")).toContainText("보관함");
  await button(dialog, "완료").click();
  await category(dialog, "카테고리 필터", "보관함");
  await expect(dialog.getByText("총 3개", { exact: true })).toBeVisible();
});

test("deleting an asset removes it from a previously cached search before refetch", async ({
  page,
}) => {
  await story(page, "browse");
  const dialog = gallery(page);
  const filename = "gallery-01.png";
  const asset = card(dialog, filename);
  await search(dialog).fill(filename);
  await expect(dialog.getByText("총 1개", { exact: true })).toBeVisible();
  await expect(asset).toBeVisible();
  await button(dialog, "필터 초기화").click();
  await expect(card(dialog, "gallery-02.png")).toBeVisible();

  await asset.click();
  const detail = dialog.getByRole("region", { name: "에셋 상세" });
  await button(detail, "삭제").click();
  const confirmation = page.getByRole("dialog", { name: "에셋 삭제 확인" });
  await button(confirmation, "삭제").click();
  await expect(dialog).toBeVisible();
  await expect(asset).toHaveCount(0);

  await search(dialog).fill(filename);
  await expect(
    dialog.getByRole("region", { name: "에셋 목록을 불러오는 중" }),
  ).toBeVisible();
  await expect(asset).toHaveCount(0);
  await expect(button(dialog, "본문에 삽입")).toBeDisabled();
  await expect(
    dialog.getByText("검색 조건에 맞는 에셋이 없습니다.", { exact: true }),
  ).toBeVisible();
});

test("deleting a draft category restores the saved category and preserves the alias draft", async ({
  page,
}) => {
  await story(page, "browse");
  const dialog = gallery(page);
  await button(dialog, "업로드").click();
  await card(dialog, "gallery-01.png").click();
  const detail = dialog.getByRole("region", { name: "에셋 상세" });
  const alias = detail.getByRole("textbox", { name: "별명" });
  await alias.fill("아침 바다 새 별명");
  await category(detail, "카테고리", "보관함");

  await button(dialog, "카테고리 관리").click();
  const manager = page.getByRole("dialog", { name: "에셋 카테고리 관리" });
  const categoryName = manager.getByRole("textbox", { name: "보관함 이름" });
  await button(categoryName.locator(".."), "삭제").click();
  const confirmation = page.getByRole("dialog", {
    name: "에셋 카테고리 삭제 확인",
  });
  await button(confirmation, "삭제").click();
  await expect(manager).toBeVisible();
  await expect(categoryName).toHaveCount(0);
  await button(manager, "카테고리 관리 닫기").click();

  await expect(alias).toHaveValue("아침 바다 새 별명");
  await expect(button(detail, "카테고리")).toHaveText("기본");
  const saving = page.waitForRequest(
    (request) =>
      request.method() === "PATCH" &&
      new URL(request.url()).pathname === "/assets/1",
  );
  await button(detail, "저장").click();
  expect((await saving).postDataJSON()).toMatchObject({
    displayName: "아침 바다 새 별명",
    categoryId: 1,
  });
  await expect(tile(dialog, "gallery-01.png")).toContainText(
    "아침 바다 새 별명",
  );
});

test("bulk deletion clears the previous Shift-selection anchor", async ({
  page,
}) => {
  await story(page, "browse");
  const dialog = gallery(page);
  await button(dialog, "선택").click();
  await card(dialog, "gallery-01.png").click();
  await card(dialog, "gallery-03.png").click();
  await expect(dialog.getByText("선택됨 2개", { exact: true })).toBeVisible();
  await button(dialog, "삭제").click();
  const confirmation = page.getByRole("dialog", {
    name: "에셋 일괄 삭제 확인",
  });
  await button(confirmation, "삭제").click();
  await expect(dialog.getByText("선택됨 0개", { exact: true })).toBeVisible();
  await expect(card(dialog, "gallery-03.png")).toHaveCount(0);

  const asset = card(dialog, "gallery-06.png");
  await asset.click({ modifiers: ["Shift"] });
  await expect(asset).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByText("선택됨 1개", { exact: true })).toBeVisible();
});

test("closing the gallery clears bulk selection before reopening", async ({
  page,
}) => {
  await story(page, "browse");
  const dialog = gallery(page);
  const asset = card(dialog, "gallery-01.png");
  await button(dialog, "선택").click();
  await asset.click();
  await expect(asset).toHaveAttribute("aria-pressed", "true");
  await button(dialog, "닫기").click();
  await expect(dialog).toHaveCount(0);

  await button(page, "이미지 삽입").click();
  await expect(button(dialog, "선택")).toBeEnabled();
  await expect(dialog.getByLabel("기기에서 본문에 추가")).toBeEnabled();
  await expect(asset).not.toHaveAttribute("aria-pressed", "true");
  await asset.click();
  await expect(button(dialog, "본문에 삽입")).toBeEnabled();
});

test("mobile gallery puts details below the grid and keeps the insert action in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await story(page, "mobile");
  const dialog = gallery(page);
  const asset = card(dialog, "gallery-01.png");
  await asset.click();
  const detail = dialog.getByRole("region", { name: "에셋 상세" });
  await expect(detail).toBeVisible();
  const [assetBounds, detailBounds] = await Promise.all([
    asset.boundingBox(),
    detail.boundingBox(),
  ]);
  expect(assetBounds).not.toBeNull();
  expect(detailBounds).not.toBeNull();
  expect(detailBounds!.y).toBeGreaterThan(assetBounds!.y + assetBounds!.height);
  await expect(button(dialog, "본문에 삽입")).toBeInViewport();
  await button(detail, "다음 에셋").click();
  await expect(detail.getByRole("textbox", { name: "별명" })).toHaveValue(
    "숲길 02",
  );
  await button(detail, "이전 에셋").click();
  await expect(detail.getByRole("textbox", { name: "별명" })).toHaveValue(
    "아침 바다 01",
  );

  const secondAsset = card(dialog, "gallery-02.png");
  await secondAsset.scrollIntoViewIfNeeded();
  const updatedHeading = detail.getByRole("heading", { name: "숲길 02" });
  await expect(detail.getByRole("heading")).not.toBeInViewport();
  await secondAsset.click();
  await expect(updatedHeading).toBeInViewport();

  await button(detail, "에셋 상세 닫기").click();
  await page.setViewportSize({ width: 667, height: 320 });
  await button(dialog, "선택").click();
  await asset.click();
  const lastAsset = card(dialog, "gallery-18.png");
  await lastAsset.click();
  await expect(lastAsset).toBeInViewport();
  await expect(lastAsset).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByText("선택됨 2개", { exact: true })).toBeVisible();

  await button(dialog, "완료").click();
  await page.setViewportSize({ width: 375, height: 812 });
  const pagination = dialog.getByRole("navigation", {
    name: "관리자 에셋 페이지네이션",
  });
  const jumpForward = button(pagination, "5 pages forward");
  await jumpForward.click();
  await expect(button(pagination, "Page 6")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(pagination.getByText("…", { exact: true })).toHaveCount(2);
  await expect(jumpForward).toBeInViewport({ ratio: 1 });
  await jumpForward.click();
  await expect(button(pagination, "Page 11")).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("short portrait gallery keeps the grid and pagination reachable during bulk selection", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await story(page, "mobile");
  const dialog = gallery(page);
  const pagination = dialog.getByRole("navigation", {
    name: "관리자 에셋 페이지네이션",
  });
  const jumpForward = button(pagination, "5 pages forward");
  await jumpForward.click();
  await expect(pagination.getByText("…", { exact: true })).toHaveCount(2);
  await button(dialog, "선택").click();
  await card(dialog, "gallery-91.png").click();
  const lastAsset = card(dialog, "gallery-108.png");
  await lastAsset.click();
  await expect(lastAsset).toBeInViewport();
  await expect(lastAsset).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByText("선택됨 2개", { exact: true })).toBeVisible();

  await jumpForward.click();
  await expect(button(pagination, "Page 11")).toHaveAttribute(
    "aria-current",
    "page",
  );
});
