import { test, expect } from "@playwright/test";
import { mockApi, files, apiUrl } from "./asset-test-helpers";

test("a completed thumbnail is consumed once and cannot overwrite refreshed props after a body edit or tab remount", async ({
  page,
  context,
}) => {
  const api = mockApi();
  await new Promise<void>((resolve, reject) =>
    api.server.listen(6212, "127.0.0.1", resolve).once("error", reject),
  );
  try {
    // Storybook does not inline NEXT_PUBLIC_* like Next. Forward its default API
    // origin to the same isolated mock instead of contacting a development API.
    await context.route("http://localhost:5500/**", async (route) => {
      const url = new URL(route.request().url());
      const response = await route.fetch({
        url: apiUrl + url.pathname + url.search,
      });
      await route.fulfill({ response });
    });
    await page.goto(
      "/iframe.html?id=widgets-manage-posteditor--attachment-hydration&viewMode=story",
    );
    await page.getByRole("button", { name: "정보", exact: true }).click();
    await page
      .locator('input[type="file"]')
      .last()
      .setInputFiles(files("thumbnail-A", 1));
    await expect.poll(() => api.calls.length).toBe(1);
    await expect(page.getByAltText("썸네일 미리보기")).toHaveAttribute(
      "src",
      /\/uploads\/thumbnail-A-0\.png$/,
    );
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page.getByTestId("saved-thumbnail")).toHaveText(
      /\/uploads\/thumbnail-A-0\.png$/,
    );
    const title = page.getByRole("textbox", { name: "제목", exact: true });
    const savedTitle = await title.inputValue();
    await title.fill("changed title");
    await title.fill(savedTitle);
    await page
      .getByRole("button", { name: "서버 썸네일 B 반영", exact: true })
      .click();
    await expect(page.getByAltText("썸네일 미리보기")).toHaveAttribute(
      "src",
      /\/uploads\/refreshed-B\.png$/,
    );
    await page
      .getByRole("button", { name: "전체", exact: true })
      .first()
      .click();
    await page.locator(".cm-content").click();
    await page.keyboard.insertText("body changed after refresh");
    await page.getByRole("button", { name: "정보", exact: true }).click();
    await expect(page.getByAltText("썸네일 미리보기")).toHaveAttribute(
      "src",
      /\/uploads\/refreshed-B\.png$/,
    );
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page.getByTestId("saved-thumbnail")).toHaveText(
      /\/uploads\/refreshed-B\.png$/,
    );
    expect(api.posts.at(-1)?.thumbnailUrl).toBe("/uploads/refreshed-B.png");
    expect(api.calls).toHaveLength(1);
    // New props may also contain a legacy reference while the info tab stays open.
    await page
      .getByRole("button", { name: "서버 본문 placeholder 반영", exact: true })
      .click();
    await page
      .getByRole("button", { name: "파일 다시 선택", exact: true })
      .click();
    await page
      .locator('input[type="file"]')
      .first()
      .setInputFiles(files("detached-body", 1));
    await expect.poll(() => api.calls.length).toBe(2);
    await expect(
      page.getByText("전송 완료 · 글 저장은 별도", { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "본문에 반영", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect
      .poll(() => api.posts.at(-1)?.contentMd)
      .toBe("![legacy](/uploads/detached-body-0.png)");
    expect(api.posts.at(-1)?.thumbnailUrl).toBe("/uploads/refreshed-B.png");
    const crlf =
      'before\r\n\r\n![crlf](/uploads/detached-body-0.png "title")\r\n\r\nafter';
    await page
      .getByRole("button", { name: "전체", exact: true })
      .first()
      .click();
    await page
      .getByRole("button", { name: "서버 CRLF 본문 반영", exact: true })
      .click();
    await expect(page.locator('textarea[name="contentMd"]')).toHaveValue(
      crlf.replace(/\r\n/g, "\n"),
    );
    await page.getByRole("button", { name: "정보", exact: true }).click();
    await page.getByRole("button", { name: "첨부 제거", exact: true }).click();
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect
      .poll(() => api.posts.at(-1)?.contentMd)
      .toBe("before\n\n\n\nafter");
    // Reselect through structured recovery while the new CRLF props are detached.
    await page
      .getByRole("button", { name: "서버 CRLF 본문 반영", exact: true })
      .click();
    api.rejectBody("/uploads/detached-body-0.png");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await page
      .getByRole("button", { name: "이 이미지 다시 선택", exact: true })
      .click();
    await page
      .locator('input[type="file"]')
      .first()
      .setInputFiles(files("crlf-repair", 1));
    await expect.poll(() => api.calls.length).toBe(3);
    await expect(
      page.getByText("전송 완료 · 글 저장은 별도", { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "본문에 반영", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect
      .poll(() => api.posts.at(-1)?.contentMd)
      .toBe(
        crlf
          .replace("/uploads/detached-body-0.png", "/uploads/crlf-repair-0.png")
          .replace(/\r\n/g, "\n"),
      );
  } finally {
    await new Promise<void>((resolve) => api.server.close(() => resolve()));
  }
});
