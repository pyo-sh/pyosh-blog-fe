import { expect, test, type Locator, type Page } from "@playwright/test";

const story =
  "/iframe.html?id=widgets-manage-posteditor--scroll-sync&viewMode=story";
const editorScroller = (page: Page) => page.locator(".cm-scroller");
const previewScroller = (page: Page) =>
  page.locator(".markdown-content").locator("..");

async function scrollLineToTop(page: Page, text: string) {
  const scroller = editorScroller(page);
  const line = page
    .locator(".cm-line")
    .filter({ hasText: new RegExp(`^${text}$`) });
  await expect(line).toBeAttached();
  await expect
    .poll(async () => {
      return line.evaluate((element) => {
        const scroll = element.closest(".cm-scroller")!;
        const offset =
          element.getBoundingClientRect().top -
          scroll.getBoundingClientRect().top;
        scroll.scrollTop += offset;
        return Math.abs(offset);
      });
    })
    .toBeLessThan(2);
  await expect(scroller).toBeVisible();
}

async function expectAtTop(block: Locator) {
  await expect
    .poll(() =>
      block.evaluate((element) => {
        const scroller = element.closest(".markdown-content")!.parentElement!;
        return Math.abs(
          element.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top,
        );
      }),
    )
    .toBeLessThanOrEqual(28);
}

async function routeImages(page: Page) {
  let releasePortrait!: () => void;
  const portraitReady = new Promise<void>((resolve) => {
    releasePortrait = resolve;
  });
  await page.context().route("**/scroll-sync-test/*.svg", async (route) => {
    const portrait = route.request().url().endsWith("portrait.svg");
    if (portrait) await portraitReady;
    const width = portrait ? 320 : 600;
    const height = portrait ? 700 : 230;
    await route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="teal"/></svg>`,
    });
  });
  return releasePortrait;
}

test("split editor aligns mixed images, late image loads, resizing and tab re-entry", async ({
  page,
}) => {
  const releasePortrait = await routeImages(page);
  try {
    await page.goto(story);
    await page
      .getByRole("button", { name: "에디터 + 프리뷰", exact: true })
      .click();
    const b = page.locator(".markdown-content h2").filter({ hasText: /^B$/ });
    const c = page.locator(".markdown-content h2").filter({ hasText: /^C$/ });
    await expect(c).toBeAttached();
    await scrollLineToTop(page, "## B");
    await expectAtTop(b);
    const portrait = page.locator('img[alt="portrait"]');
    await portrait.evaluate((image: HTMLImageElement) => {
      image.loading = "eager";
    });
    releasePortrait();
    await expect
      .poll(() =>
        page
          .locator('img[alt="portrait"]')
          .evaluate((image: HTMLImageElement) => image.naturalHeight),
      )
      .toBe(700);
    await expectAtTop(b);
    await expect
      .poll(() =>
        page
          .locator('img[alt^="landscape"]')
          .evaluateAll((images: HTMLImageElement[]) =>
            images.every((image) => image.naturalHeight === 230),
          ),
      )
      .toBe(true);
    await scrollLineToTop(page, "## C");
    await expectAtTop(c);
    await page.setViewportSize({ width: 1150, height: 900 });
    await scrollLineToTop(page, "## C");
    await expectAtTop(c);
    await scrollLineToTop(page, "Paragraph 1");
    await expectAtTop(
      page
        .locator(".markdown-content > p")
        .filter({ hasText: /^Paragraph 1$/ }),
    );
    await scrollLineToTop(page, "## C");
    await expectAtTop(c);
    // Manual preview navigation survives geometry changes until editor scroll resumes.
    const preview = previewScroller(page);
    await preview.dispatchEvent("wheel", { deltaY: -100 });
    await preview.evaluate((element) => {
      element.scrollTop = 150;
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect
      .poll(() => preview.evaluate((element) => element.scrollTop))
      .toBe(150);
    await scrollLineToTop(page, "## B");
    await expectAtTop(b);
    await editorScroller(page).evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect
      .poll(() => preview.evaluate((element) => element.scrollTop))
      .toBe(0);
    await editorScroller(page).evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect
      .poll(() =>
        preview.evaluate((element) =>
          Math.abs(
            element.scrollHeight - element.clientHeight - element.scrollTop,
          ),
        ),
      )
      .toBeLessThan(2);
    for (let round = 0; round < 2; round++) {
      await page.getByRole("button", { name: "에디터", exact: true }).click();
      await expect(preview).toHaveCount(0);
      await editorScroller(page).evaluate((element) => {
        element.scrollTop = 0;
      });
      await page
        .getByRole("button", { name: "에디터 + 프리뷰", exact: true })
        .click();
      await expect(c).toBeAttached();
      await scrollLineToTop(page, "## B");
      await expectAtTop(b);
    }
  } finally {
    releasePortrait();
  }
});

test("text-only paragraphs, stale worker results and short documents", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args: unknown[]) {
      if (
        typeof message?.value === "string" &&
        message.value.includes("Delayed old text")
      ) {
        setTimeout(
          () => Reflect.apply(original, this, [message, ...args]),
          800,
        );
      } else {
        Reflect.apply(original, this, [message, ...args]);
      }
    };
  });
  const release = await routeImages(page);
  release();
  await page.goto(story);
  await page
    .getByRole("button", { name: "에디터 + 프리뷰", exact: true })
    .click();
  await expect(
    page.locator(".markdown-content h2").filter({ hasText: /^C$/ }),
  ).toBeAttached();
  const input = page.locator(".cm-content");
  const replace = async (value: string) => {
    await input.click();
    await input.press("ControlOrMeta+a");
    await page.keyboard.insertText(value);
  };
  await replace("Delayed old text");
  await page.waitForTimeout(180);
  const text = Array.from(
    { length: 500 },
    (_, index) => `Text paragraph ${index + 1}`,
  ).join("\n\n");
  await replace(text);
  const block = page
    .locator(".markdown-content > p")
    .filter({ hasText: /^Text paragraph 8$/ });
  await expect(block).toBeAttached();
  await editorScroller(page).evaluate((element) => {
    element.scrollTop = 0;
  });
  await scrollLineToTop(page, "Text paragraph 8");
  await expectAtTop(block);
  await page.waitForTimeout(850);
  await expectAtTop(block);
  await expect(page.getByText("Delayed old text", { exact: true })).toHaveCount(
    0,
  );
  // Ordinary scroll frames must reuse the measured preview block coordinates.
  const measurements = await page.evaluate(async () => {
    await document.fonts.ready;
    const nextFrame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await nextFrame();
    await nextFrame();
    const original = HTMLElement.prototype.getBoundingClientRect;
    let count = 0;
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.hasAttribute("data-source-line")) count++;
      return original.call(this);
    };
    try {
      const scroll = document.querySelector<HTMLElement>(".cm-scroller")!;
      for (let index = 0; index < 6; index++) {
        scroll.scrollTop += 28;
        await nextFrame();
        await nextFrame();
      }
      return count;
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
    }
  });
  expect(measurements).toBe(0);
  await replace("Short document");
  await expect(page.locator(".markdown-content > p")).toHaveText([
    "Short document",
  ]);
  await expect
    .poll(() => previewScroller(page).evaluate((element) => element.scrollTop))
    .toBe(0);
});
