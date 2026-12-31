import { expect, test, type Page, type BrowserContext } from "@playwright/test";
import {
  mockApi,
  configureProxy,
  files,
  expectDecoded,
  appUrl,
  imageBase,
  category,
} from "./asset-test-helpers";

async function openEditor(page: Page, context: BrowserContext) {
  await configureProxy(context);
  await context.addCookies([{ name: "sessionId", value: "test", url: appUrl }]);
  await page.goto("/manage/posts/new");
  await page
    .getByRole("textbox", { name: "제목", exact: true })
    .fill("Immediate attachments");
  await page.getByRole("button", { name: "카테고리", exact: true }).click();
  await page.getByRole("option", { name: category.name }).click();
}
async function attach(page: Page, prefix: string, count: number) {
  await page.getByRole("button", { name: "이미지 삽입", exact: true }).click();
  await page
    .getByRole("dialog", { name: "이미지 삽입" })
    .locator('input[type="file"]')
    .setInputFiles(files(prefix, count));
}
async function start(api: ReturnType<typeof mockApi>) {
  await new Promise<void>((resolve, reject) =>
    api.server.listen(6212, "127.0.0.1", resolve).once("error", reject),
  );
}
async function close(api: ReturnType<typeof mockApi>, context: BrowserContext) {
  // Finish forwarding in-flight proxy requests while the fixture is still listening.
  await context.unrouteAll({ behavior: "wait" });
  await new Promise<void>((resolve) => api.server.close(() => resolve()));
}
function editor(page: Page) {
  return page.locator(".cm-content");
}
async function redoEdit(page: Page) {
  const isMac = await page.evaluate(() => navigator.platform.startsWith("Mac"));
  await editor(page).press(isMac ? "Meta+Shift+Z" : "Control+y");
}

async function source(page: Page) {
  return page.locator('textarea[name="contentMd"]').inputValue();
}

test("11 files upload before save, cap concurrency, preserve typing/tab switches and reuse URLs after save failure", async ({
  page,
  context,
}) => {
  const api = mockApi({ delayMs: 700, saveDelayMs: 1100 });
  await start(api);
  try {
    await openEditor(page, context);
    await attach(page, "eleven", 11);
    await expect.poll(() => api.calls.length).toBeGreaterThanOrEqual(3);
    await editor(page).press("End");
    await page.keyboard.insertText("\nlatest typing");
    await page
      .getByRole("textbox", { name: "제목", exact: true })
      .fill("Edited during uploads");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(
      page.getByText("첨부가 완료되지 않았습니다.", { exact: false }),
    ).toBeVisible();
    expect(api.saveAttempts).toBe(0);
    await page.getByRole("button", { name: "정보", exact: true }).click();
    await expect.poll(() => api.calls.length).toBe(11);
    await expect.poll(() => api.assets.length).toBe(11);
    await page
      .getByRole("button", { name: "전체", exact: true })
      .first()
      .click();
    await expect(page.locator(".cm-pending-attachment")).toHaveCount(0);
    const markdown = await source(page);
    expect(markdown).toContain("latest typing");
    expect(markdown.match(/\/uploads\/eleven-\d+\.png/g)).toEqual(
      Array.from({ length: 11 }, (_, i) => `/uploads/eleven-${i}.png`),
    );
    expect(api.maxActive).toBeLessThanOrEqual(3);
    expect(api.calls.every((batch) => batch.length === 1)).toBe(true);
    api.failSave();
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(
      page.getByRole("textbox", { name: "제목", exact: true }),
    ).toBeDisabled();
    await expect(editor(page)).toHaveAttribute("contenteditable", "false");
    for (const shortcut of [
      "ControlOrMeta+b",
      "ControlOrMeta+i",
      "ControlOrMeta+k",
      "ControlOrMeta+z",
    ]) {
      await editor(page).press(shortcut);
    }
    await expect.poll(() => source(page)).toBe(markdown);

    await expect(
      page.getByText("post save failed", { exact: true }),
    ).toBeVisible();
    expect(await source(page)).toBe(markdown);
    await expect(
      page.getByRole("textbox", { name: "제목", exact: true }),
    ).toHaveValue("Edited during uploads");
    await page.getByRole("button", { name: "저장", exact: true }).dblclick();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.saveAttempts).toBe(2);
    expect(api.calls).toHaveLength(11);
    expect(api.posts[0].contentMd).toBe(markdown);
    expect(api.savePayloads.map(({ contentMd }) => contentMd)).toEqual([
      markdown,
      markdown,
    ]);
  } finally {
    await close(api, context);
  }
});

test("7 files retry only one failed attachment; current-session temporary assets can be picked as thumbnail", async ({
  page,
  context,
}) => {
  const api = mockApi({ failNames: new Set(["mixed-3.png"]) });
  await start(api);
  try {
    await openEditor(page, context);
    await attach(page, "mixed", 7);
    await expect(
      page.getByText("retry this file", { exact: true }),
    ).toBeVisible();
    await expect.poll(() => api.assets.length).toBe(6);
    await page.getByRole("button", { name: "보관", exact: true }).click();
    expect(api.saveAttempts).toBe(0);
    await page.getByRole("button", { name: "재시도", exact: true }).click();
    await expect.poll(() => api.assets.length).toBe(7);
    await expect(page.locator(".cm-pending-attachment")).toHaveCount(0);
    expect(
      api.calls.flat().filter((name) => name === "mixed-3.png"),
    ).toHaveLength(2);
    expect(api.calls).toHaveLength(8);
    await page
      .getByRole("button", { name: "에셋 갤러리", exact: true })
      .click();
    const picker = page.getByRole("dialog", { name: "에셋 선택" });
    const session = picker.getByRole("region", { name: "현재 글 첨부" });
    await expect(session).toBeVisible();
    await session.getByRole("button", { name: /mixed-0.png/ }).click();
    await picker.getByRole("button", { name: "선택", exact: true }).click();
    await expectDecoded(page.getByAltText("썸네일 미리보기"), 1);
    await page.getByRole("button", { name: "보관", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.posts[0].status).toBe("archived");
    expect(api.posts[0].thumbnailUrl).toBe("/uploads/mixed-0.png");
  } finally {
    await close(api, context);
  }
});

test("thumbnail replacement cancels late upload; paste/drop start independent uploads; missing temporary endpoint never falls back", async ({
  page,
  context,
}) => {
  const api = mockApi({ delayMs: 500, temporaryStatus: 404 });
  await start(api);
  try {
    await openEditor(page, context);
    await attach(page, "unsupported", 1);
    await expect(
      page.getByText("temporary endpoint unavailable", { exact: true }),
    ).toBeVisible();
    expect(api.calls).toHaveLength(1);
    await page
      .getByRole("button", { name: "발행", exact: true })
      .last()
      .click();
    await page
      .getByRole("dialog", { name: "게시글 발행 확인" })
      .getByRole("button", { name: "발행", exact: true })
      .click();
    expect(api.saveAttempts).toBe(0);
    await expect(
      page.getByRole("dialog", { name: "게시글 발행 확인" }),
    ).not.toBeVisible();
    await page.getByRole("button", { name: "첨부 제거", exact: true }).click();
    await page.getByRole("button", { name: "정보", exact: true }).click();
    await page
      .locator('input[type="file"]')
      .last()
      .setInputFiles(files("thumbnail", 1));
    await expect.poll(() => api.calls.length).toBe(2);
    await page.getByRole("button", { name: "URL", exact: true }).click();
    await page
      .getByRole("textbox", { name: "썸네일 URL" })
      .fill("https://example.com/replacement.png");
    await page.waitForTimeout(700);
    await expect(page.getByRole("textbox", { name: "썸네일 URL" })).toHaveValue(
      "https://example.com/replacement.png",
    );
    await page
      .getByRole("button", { name: "전체", exact: true })
      .first()
      .click();
    for (const kind of ["paste", "drop"]) {
      await editor(page).evaluate((element, kind) => {
        const data = new DataTransfer();
        data.items.add(new File(["png"], `${kind}.png`, { type: "image/png" }));
        element.dispatchEvent(
          kind === "paste"
            ? new ClipboardEvent("paste", {
                clipboardData: data,
                bubbles: true,
                cancelable: true,
              })
            : new DragEvent("drop", {
                dataTransfer: data,
                bubbles: true,
                cancelable: true,
              }),
        );
      }, kind);
    }
    await expect.poll(() => api.calls.length).toBe(4);
    expect(api.calls.flat()).toEqual(
      expect.arrayContaining(["paste.png", "drop.png"]),
    );
  } finally {
    await close(api, context);
  }
});

test("deleting six attachment ranges aborts uploads, ignores late results, and undo offers reselection without duplicate uploads", async ({
  page,
  context,
}) => {
  const api = mockApi({ delayMs: 700 });
  await start(api);
  try {
    await openEditor(page, context);
    await editor(page).click();
    await page.keyboard.insertText("left right");
    await editor(page).press("Home");
    await editor(page).press("ArrowRight");
    await attach(page, "deleted", 6);
    await expect.poll(() => api.calls.length).toBe(3);
    await editor(page).press("ControlOrMeta+a");
    await editor(page).press("Backspace");
    await expect.poll(() => source(page)).toBe("");
    await page.waitForTimeout(900);
    expect(await source(page)).toBe("");
    expect(api.calls).toHaveLength(3);
    await editor(page).press("ControlOrMeta+z");
    expect(await source(page)).toBe("left right");
    await expect(page.locator(".cm-pending-attachment").first()).toBeAttached();
    await expect(
      page.getByRole("button", { name: "파일 다시 선택", exact: true }),
    ).toHaveCount(6);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    expect(api.saveAttempts).toBe(0);
    expect(api.calls).toHaveLength(3);
  } finally {
    await close(api, context);
  }
});

test("reload confirms unsaved changes and does not claim to recover local attachments", async ({
  page,
  context,
}) => {
  const api = mockApi({ delayMs: 500 });
  await start(api);
  try {
    await openEditor(page, context);
    await attach(page, "reload", 1);
    await expect(
      page.getByText("첨부 전송과 글 저장은 별개입니다.", { exact: false }),
    ).toBeVisible();
    const dialogPromise = page.waitForEvent("dialog");
    const navigation = page.reload();
    const dialog = await dialogPromise;
    expect(dialog.type()).toBe("beforeunload");
    await dialog.accept();
    await navigation;
    await expect(
      page.getByRole("textbox", { name: "제목", exact: true }),
    ).toHaveValue("");
    expect(await source(page)).toBe("");
    expect(api.posts).toHaveLength(0);
  } finally {
    await close(api, context);
  }
});

test("replacing an invalid thumbnail clears stale recovery controls and preserves the valid pending replacement", async ({
  page,
  context,
}) => {
  const api = mockApi({ delayMs: 500 });
  await start(api);
  try {
    await openEditor(page, context);
    await page.getByRole("button", { name: "정보", exact: true }).click();
    await page.getByRole("button", { name: "URL", exact: true }).click();
    await page
      .getByRole("textbox", { name: "썸네일 URL" })
      .fill(`${imageBase}/uploads/stale.png`);
    api.rejectThumbnail("/uploads/stale.png");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "이 참조 제거" }),
    ).toBeVisible();
    await page
      .locator('input[type="file"]')
      .last()
      .setInputFiles(files("valid-thumbnail", 1));
    await expect(
      page.getByRole("button", { name: "이 참조 제거" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "이 이미지 다시 선택" }),
    ).toHaveCount(0);
    await expect.poll(() => api.assets.length).toBe(1);
    await expect(page.getByAltText("썸네일 미리보기")).toHaveAttribute(
      "src",
      `${imageBase}/uploads/valid-thumbnail-0.png`,
    );
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.posts[0].thumbnailUrl).toBe("/uploads/valid-thumbnail-0.png");
    expect(api.calls).toHaveLength(1);
  } finally {
    await close(api, context);
  }
});

test("save completion after leaving the editor refreshes assets without navigating away from the new screen", async ({
  page,
  context,
}) => {
  const api = mockApi();
  const releaseSave = api.holdSave();
  await start(api);
  try {
    await openEditor(page, context);
    await attach(page, "late-save", 1);
    await expect(page.locator(".cm-pending-attachment")).toHaveCount(0);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await page.getByRole("link", { name: "에셋", exact: true }).click();
    await expect(page).toHaveURL(/\/manage\/assets$/, { timeout: 30_000 });
    releaseSave();
    await expect.poll(() => api.posts.length).toBe(1);
    await expectDecoded(
      page.locator(`img[src='${imageBase}/uploads/late-save-0.png']`),
      1,
    );
    await expect(page).toHaveURL(/\/manage\/assets$/);
  } finally {
    releaseSave();
    await close(api, context);
  }
});

test("canonical aliases remove and recover shared reference images while preserving ordinary links and undo/redo", async ({
  page,
  context,
}) => {
  const api = mockApi();
  await start(api);
  try {
    await openEditor(page, context);
    await attach(page, "alias", 1);
    await expect(page.locator(".cm-pending-attachment")).toHaveCount(0);
    const alias = `${imageBase}/uploads/alias-0.png`;
    const definition = `[asset]: <${alias}> "shared title"`;
    const markdown = `![inline](${alias}) ![photo][asset] [download][asset]\n\n${definition}`;
    const removed = `  [download][asset]\n\n${definition}`;
    await editor(page).press("ControlOrMeta+a");
    await page.keyboard.insertText(markdown);
    await page.getByRole("button", { name: "첨부 제거", exact: true }).click();
    await expect.poll(() => source(page)).toBe(removed);
    await editor(page).press("ControlOrMeta+z");
    await expect.poll(() => source(page)).toBe(markdown);
    await redoEdit(page);
    await expect.poll(() => source(page)).toBe(removed);
    await editor(page).press("ControlOrMeta+z");
    api.rejectBody("/uploads/alias-0.png");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await page.getByRole("button", { name: "이 이미지 다시 선택" }).click();
    await page
      .locator('input[type="file"]')
      .first()
      .setInputFiles(files("recovered-alias", 1));
    await expect
      .poll(() => source(page))
      .toBe(
        `![inline](/uploads/recovered-alias-0.png) ![photo](/uploads/recovered-alias-0.png "shared title") [download][asset]\n\n${definition}`,
      );
    expect(api.calls).toHaveLength(2);
    await page
      .locator("[data-attachment-id]")
      .filter({ hasText: "recovered-alias-0" })
      .getByRole("button", { name: "첨부 제거", exact: true })
      .click();
    await expect.poll(() => source(page)).toBe(removed);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.posts[0].contentMd).toBe(removed);
  } finally {
    await close(api, context);
  }
});

for (const code of ["ASSET_UPLOAD_EXPIRED", "ASSET_UPLOAD_KEY_CONFLICT"]) {
  test(`thumbnail ${code} offers a new file instead of an ineffective retry`, async ({
    page,
    context,
  }) => {
    const api = mockApi({ temporaryStatus: 409, temporaryCode: code });
    await start(api);
    try {
      await openEditor(page, context);
      await page.getByRole("button", { name: "정보", exact: true }).click();
      await page
        .locator('input[type="file"]')
        .last()
        .setInputFiles(files("expired-thumbnail", 1));
      await expect(
        page.getByRole("button", { name: "새 파일 선택", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "재시도", exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByText("이 첨부는 다시 전송할 수 없습니다.", { exact: false }),
      ).toBeVisible();
      await page.getByRole("button", { name: "저장", exact: true }).click();
      expect(api.saveAttempts).toBe(0);
      expect(api.calls).toHaveLength(1);
    } finally {
      await close(api, context);
    }
  });
}

test("a manually pasted thumbnail placeholder without a queue entry blocks save/archive/publish and exposes repair", async ({
  page,
  context,
}) => {
  const api = mockApi();
  await start(api);
  try {
    await openEditor(page, context);
    await page.getByRole("button", { name: "정보", exact: true }).click();
    await page.getByRole("button", { name: "URL", exact: true }).click();
    await page
      .getByRole("textbox", { name: "썸네일 URL" })
      .fill("  pending-upload:orphan  ");
    for (const name of ["저장", "보관"]) {
      await page.getByRole("button", { name, exact: true }).click();
      await expect(
        page.getByText("썸네일에 미완료 첨부 주소가 남아 있습니다.", {
          exact: false,
        }),
      ).toBeVisible();
    }
    await page
      .getByRole("button", { name: "발행", exact: true })
      .last()
      .click();
    await page
      .getByRole("dialog", { name: "게시글 발행 확인" })
      .getByRole("button", { name: "발행", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "게시글 발행 확인" }),
    ).not.toBeVisible();
    expect(api.saveAttempts).toBe(0);
    expect(api.calls).toHaveLength(0);
    await page
      .getByRole("textbox", { name: "썸네일 URL" })
      .fill("https://example.com/valid-thumbnail.png");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.posts[0].thumbnailUrl).toBe(
      "https://example.com/valid-thumbnail.png",
    );
  } finally {
    await close(api, context);
  }
});

test("a structured publish reference failure closes the modal and exposes recovery before republishing", async ({
  page,
  context,
}) => {
  const api = mockApi();
  await start(api);
  try {
    await openEditor(page, context);
    await editor(page).click();
    await page.keyboard.insertText("![expired](/uploads/expired.png)");
    api.rejectBody("/uploads/expired.png");
    async function publish() {
      await page
        .locator("form")
        .getByRole("button", { name: "발행", exact: true })
        .last()
        .click();
      await page
        .getByRole("dialog", { name: "게시글 발행 확인" })
        .getByRole("button", { name: "발행", exact: true })
        .click();
    }
    await publish();
    await expect(
      page.getByRole("dialog", { name: "게시글 발행 확인" }),
    ).not.toBeVisible();
    await page
      .getByRole("button", { name: "이 참조 제거", exact: true })
      .click();
    await expect.poll(() => source(page)).toBe("");
    await publish();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.posts[0].status).toBe("published");
    expect(api.saveAttempts).toBe(2);
  } finally {
    await close(api, context);
  }
});

test("empty legacy IDs and unowned reserved comments recover with a fresh upload while code examples remain literal", async ({
  page,
  context,
}) => {
  const api = mockApi({ delayMs: 500 });
  await start(api);
  try {
    await openEditor(page, context);
    const examples =
      "`<!-- pyosh-upload:example -->`\n\n```md\n<!-- pyosh-upload:code -->\n```\n\n";
    await editor(page).click();
    await page.keyboard.insertText(examples + "![old](pending-upload:)");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    expect(api.saveAttempts).toBe(0);
    await page
      .getByRole("button", { name: "파일 다시 선택", exact: true })
      .click();
    await page
      .locator('input[type="file"]')
      .first()
      .setInputFiles(files("legacy-repair", 1));
    await expect(page.locator(".cm-pending-attachment").first()).toBeAttached();
    await expect
      .poll(() => source(page))
      .toContain("/uploads/legacy-repair-0.png");
    expect(await source(page)).toBe(
      examples + "![old](/uploads/legacy-repair-0.png)",
    );
    await editor(page).press("ControlOrMeta+End");
    await page.keyboard.insertText("\n\n<!-- pyosh-upload: -->");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    expect(api.saveAttempts).toBe(0);
    await page
      .locator('[data-attachment-id=""]')
      .getByRole("button", { name: "첨부 제거", exact: true })
      .click();
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.calls).toHaveLength(1);
    expect(api.posts[0].contentMd).toContain(examples);
  } finally {
    await close(api, context);
  }
});

test("undoing ordinary typing while an upload is active still applies its successful URL automatically", async ({
  page,
  context,
}) => {
  const api = mockApi({ delayMs: 1500 });
  await start(api);
  try {
    await openEditor(page, context);
    await attach(page, "typing-undo", 1);
    await editor(page).press("ControlOrMeta+End");
    await page.keyboard.insertText("\nordinary typing");
    await editor(page).press("ControlOrMeta+z");
    await expect.poll(() => source(page)).not.toContain("ordinary typing");
    await expect
      .poll(() => source(page))
      .toBe("![typing-undo-0](/uploads/typing-undo-0.png)");
    await expect(
      page.getByRole("button", { name: "본문에 반영", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.calls).toHaveLength(1);
  } finally {
    await close(api, context);
  }
});

test("an unterminated inline-code example cannot hide a later unresolved comment from submission", async ({
  page,
  context,
}) => {
  const api = mockApi();
  await start(api);
  try {
    await openEditor(page, context);
    await editor(page).click();
    await page.keyboard.insertText(
      "`<!-- pyosh-upload:example`\n\n<!-- pyosh-upload:abc -->",
    );
    await page.getByRole("button", { name: "저장", exact: true }).click();
    expect(api.saveAttempts).toBe(0);
    await page
      .locator('[data-attachment-id="abc"]')
      .getByRole("button", { name: "첨부 제거", exact: true })
      .click();
    await expect
      .poll(() => source(page))
      .toBe("`<!-- pyosh-upload:example`\n\n");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
  } finally {
    await close(api, context);
  }
});

test("expired linked images recover without removing the enclosing link", async ({
  page,
  context,
}) => {
  const api = mockApi({ delayMs: 300 });
  await start(api);
  try {
    await openEditor(page, context);
    const original =
      '[![linked](/uploads/expired-linked.png "image title")](https://example.com "link title")';
    await editor(page).click();
    await page.keyboard.insertText(original);
    api.rejectBody("/uploads/expired-linked.png");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await page
      .getByRole("button", { name: "이 이미지 다시 선택", exact: true })
      .click();
    await page
      .locator('input[type="file"]')
      .first()
      .setInputFiles(files("linked-recovery", 1));
    const repaired = original.replace(
      "/uploads/expired-linked.png",
      "/uploads/linked-recovery-0.png",
    );
    await expect.poll(() => source(page)).toBe(repaired);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.posts[0].contentMd).toBe(repaired);
    expect(api.calls).toHaveLength(1);
  } finally {
    await close(api, context);
  }
});

test("mixed-case legacy schemes block every submission and support inline removal and reference reselection", async ({
  page,
  context,
}) => {
  const api = mockApi({ delayMs: 300 });
  await start(api);
  try {
    await openEditor(page, context);
    const definition = '[pending]: PeNdInG-UpLoAd:Def "title"';
    await editor(page).click();
    await page.keyboard.insertText(
      "![inline](PENDING-UPLOAD:AbC) ![ref][pending] [download][pending]\n\n" +
        definition,
    );
    for (const name of ["저장", "보관"]) {
      await page.getByRole("button", { name, exact: true }).click();
      await expect(
        page.getByText("첨부가 완료되지 않았습니다.", { exact: false }),
      ).toBeVisible();
    }
    await page
      .locator("form")
      .getByRole("button", { name: "발행", exact: true })
      .last()
      .click();
    await page
      .getByRole("dialog", { name: "게시글 발행 확인" })
      .getByRole("button", { name: "발행", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "게시글 발행 확인" }),
    ).not.toBeVisible();
    expect(api.saveAttempts).toBe(0);
    await page
      .locator('[data-attachment-id="AbC"]')
      .getByRole("button", { name: "첨부 제거", exact: true })
      .click();
    await expect.poll(() => source(page)).not.toContain("![inline]");
    await page
      .locator('[data-attachment-id="Def"]')
      .getByRole("button", { name: "파일 다시 선택", exact: true })
      .click();
    await page
      .locator('input[type="file"]')
      .first()
      .setInputFiles(files("mixed-body", 1));
    const repaired =
      ' ![ref](/uploads/mixed-body-0.png "title") [download][pending]\n\n' +
      definition;
    await expect.poll(() => source(page)).toBe(repaired);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.posts[0].contentMd).toBe(repaired);
    expect(api.calls).toHaveLength(1);
  } finally {
    await close(api, context);
  }
});

test("selecting descriptive text before attaching multiple local files preserves the first alt through undo and redo", async ({
  page,
  context,
}) => {
  const api = mockApi({
    uploadDelayMs: (name) => (name.endsWith("-0.png") ? 1000 : 100),
  });
  await start(api);
  try {
    await openEditor(page, context);
    await editor(page).click();
    await page.keyboard.insertText("  Descriptive [text]  ");
    await editor(page).press("ControlOrMeta+a");
    await attach(page, "selected-alt", 2);
    await expect(page.locator(".cm-pending-attachment")).toHaveCount(0);
    expect(api.assets.map(({ url }) => url)).toEqual([
      "/uploads/selected-alt-1.png",
      "/uploads/selected-alt-0.png",
    ]);
    const first = "![Descriptive \\[text\\]](/uploads/selected-alt-0.png)";
    const second = "![selected-alt-1](/uploads/selected-alt-1.png)";
    await expect.poll(() => source(page)).toBe(first + "\n" + second);
    await editor(page).press("ControlOrMeta+z");
    await expect(page.locator(".cm-pending-attachment").first()).toBeAttached();
    await redoEdit(page);
    await expect.poll(() => source(page)).toBe(first + "\n" + second);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.posts[0].contentMd).toBe(first + "\n" + second);
    expect(api.calls).toHaveLength(2);
  } finally {
    await close(api, context);
  }
});

test("removing a legacy attachment leaves an unfinished ID with the same prefix intact", async ({
  page,
  context,
}) => {
  const api = mockApi();
  await start(api);
  try {
    await openEditor(page, context);
    const unfinished = "![second](pending-upload:abcXYZ";
    await editor(page).click();
    await page.keyboard.insertText(
      "![first](pending-upload:abc)\n\n" + unfinished,
    );
    await page
      .locator('[data-attachment-id="abc"]')
      .getByRole("button", { name: "첨부 제거", exact: true })
      .click();
    await expect.poll(() => source(page)).toBe("\n\n" + unfinished);
  } finally {
    await close(api, context);
  }
});

test("the first save after thumbnail completion submits the current thumbnail and body", async ({
  page,
  context,
}) => {
  const api = mockApi({ delayMs: 700 });
  await start(api);
  try {
    await openEditor(page, context);
    await editor(page).click();
    await page.keyboard.insertText("current editor body");
    await page.getByRole("button", { name: "정보", exact: true }).click();
    const finished = page.waitForResponse(
      (response) =>
        response.url().endsWith("/assets/upload/temporary") &&
        response.status() === 201,
    );
    await page
      .locator('input[type="file"]')
      .last()
      .setInputFiles(files("snapshot-thumb", 1));
    await finished;
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.savePayloads).toHaveLength(1);
    expect(api.savePayloads[0]).toMatchObject({
      contentMd: "current editor body",
      thumbnailUrl: "/uploads/snapshot-thumb-0.png",
    });
  } finally {
    await close(api, context);
  }
});

test("legacy destinations inside image descriptions stay literal during recovery", async ({
  page,
  context,
}) => {
  const api = mockApi();
  await start(api);
  try {
    await openEditor(page, context);
    const nested =
      "![outer ![literal](pending-upload:nested)](https://example.com/outer.png)";
    const linked =
      '[![old](pending-upload:linked "caption")](https://example.com)';
    await editor(page).click();
    await page.keyboard.insertText(nested + "\n\n" + linked);
    await expect(page.locator('[data-attachment-id="nested"]')).toHaveCount(0);
    await page
      .locator('[data-attachment-id="linked"]')
      .getByRole("button", { name: "파일 다시 선택" })
      .click();
    await page
      .locator('input[type="file"]')
      .first()
      .setInputFiles(files("nested", 1));
    const expected =
      nested +
      "\n\n" +
      linked.replace("pending-upload:linked", "/uploads/nested-0.png");
    await expect.poll(() => source(page)).toBe(expected);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.posts[0].contentMd).toBe(expected);
  } finally {
    await close(api, context);
  }
});

test("an upload inside a fenced block can be placed at a valid cursor position without another upload", async ({
  page,
  context,
}) => {
  const api = mockApi();
  await start(api);
  try {
    await openEditor(page, context);
    const markdown = "```md\nexample\n```\n\n";
    await editor(page).click();
    await page.keyboard.insertText(markdown);
    await editor(page).press("ControlOrMeta+Home");
    await editor(page).press("ArrowDown");
    await attach(page, "fence", 1);
    await expect(
      page.getByText("이 위치에서는 이미지를 표시할 수 없습니다.", {
        exact: false,
      }),
    ).toBeVisible();
    expect(await source(page)).toBe(markdown);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    expect(api.saveAttempts).toBe(0);
    await editor(page).press("ControlOrMeta+End");
    await page.getByRole("button", { name: "커서 위치에 삽입" }).click();
    await expect
      .poll(() => source(page))
      .toBe(markdown + "![fence-0](/uploads/fence-0.png)");
    expect(api.calls).toHaveLength(1);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
  } finally {
    await close(api, context);
  }
});

test("manually fixing invalid body references removes recovery controls", async ({
  page,
  context,
}) => {
  const api = mockApi();
  await start(api);
  try {
    await openEditor(page, context);
    await editor(page).click();
    await page.keyboard.insertText(
      "![old](/uploads/expired.png) ![another](/uploads/expired.png)",
    );
    api.rejectBody("/uploads/expired.png");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "이 이미지 다시 선택" }),
    ).toBeVisible();
    await editor(page).press("ControlOrMeta+a");
    await page.keyboard.insertText("corrected body");
    await expect(
      page.getByRole("button", { name: "이 이미지 다시 선택" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "이 참조 제거" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.posts[0].contentMd).toBe("corrected body");
  } finally {
    await close(api, context);
  }
});

test("discarding a failed thumbnail replacement keeps the previous thumbnail on save", async ({
  page,
  context,
}) => {
  const api = mockApi({ failNames: new Set(["failed-thumbnail-0.png"]) });
  await start(api);
  try {
    await openEditor(page, context);
    await page.getByRole("button", { name: "정보", exact: true }).click();
    await page.getByRole("button", { name: "URL", exact: true }).click();
    const url = page.getByRole("textbox", { name: "썸네일 URL" });
    const original = `${imageBase}/uploads/existing-thumbnail.png`;
    await url.fill(original);
    await page
      .locator('input[type="file"]')
      .last()
      .setInputFiles(files("failed-thumbnail", 1));
    await expect(
      page.getByText("retry this file", { exact: true }),
    ).toBeVisible();
    await expect(url).toHaveValue(original);
    await page.getByRole("button", { name: "첨부 제거", exact: true }).click();
    await expect(page.getByAltText("썸네일 미리보기")).toHaveAttribute(
      "src",
      original,
    );
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.posts[0].thumbnailUrl).toBe("/uploads/existing-thumbnail.png");
  } finally {
    await close(api, context);
  }
});

test("offline save releases the editor and reconnecting only saves on request", async ({
  page,
  context,
}) => {
  const api = mockApi();
  await start(api);
  try {
    await openEditor(page, context);
    await editor(page).click();
    await page.keyboard.insertText("Before offline save");
    await context.setOffline(true);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(
      page.getByText("오프라인 상태입니다. 연결 후 다시 저장해 주세요."),
    ).toBeVisible();
    await expect(editor(page)).toBeEditable();
    await editor(page).press("End");
    await page.keyboard.insertText(" and edited offline");
    await expect
      .poll(() => source(page))
      .toBe("Before offline save and edited offline");
    expect(api.saveAttempts).toBe(0);

    await context.setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.saveAttempts).toBe(1);
    expect(api.posts[0].contentMd).toBe(
      "Before offline save and edited offline",
    );
  } finally {
    await context.setOffline(false);
    await close(api, context);
  }
});

test("a save whose response times out releases the draft and reports an unknown result", async ({
  page,
  context,
}) => {
  const api = mockApi();
  const releaseSave = api.holdSave();
  await start(api);
  try {
    await page.addInitScript(() => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = (milliseconds) =>
        timeout(milliseconds === 30_000 ? 1000 : milliseconds);
    });
    await openEditor(page, context);
    await editor(page).click();
    await page.keyboard.insertText("Draft with delayed response");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => api.saveAttempts).toBe(1);
    await expect(
      page.getByText(
        "저장 결과를 확인할 수 없습니다. 다시 저장하기 전에 게시글 목록을 확인해 주세요.",
      ),
    ).toBeVisible();
    await expect(editor(page)).toBeEditable();
    await expect.poll(() => source(page)).toBe("Draft with delayed response");
    releaseSave();
    await expect.poll(() => api.posts.length).toBe(1);
    expect(api.saveAttempts).toBe(1);
  } finally {
    releaseSave();
    await close(api, context);
  }
});

for (const selected of [false, true]) {
  test(`reselecting a file ${selected ? "preserves selected alt text" : "uses the replacement filename"}`, async ({
    page,
    context,
  }) => {
    const api = mockApi({ failNames: new Set(["original-alt-0.png"]) });
    await start(api);
    try {
      await openEditor(page, context);
      if (selected) {
        await editor(page).click();
        await page.keyboard.insertText("Selected description");
        await editor(page).press("ControlOrMeta+a");
      }
      await attach(page, "original-alt", 1);
      const reselect = page.getByRole("button", {
        name: "파일 다시 선택",
        exact: true,
      });
      const chooser = page.waitForEvent("filechooser");
      await reselect.click();
      await (await chooser).setFiles(files("replacement-alt", 1));
      const alt = selected ? "Selected description" : "replacement-alt-0";
      await expect
        .poll(() => source(page))
        .toBe(`![${alt}](/uploads/replacement-alt-0.png)`);
    } finally {
      await close(api, context);
    }
  });
}
