import { createServer, type IncomingMessage } from "node:http";
import {
  expect,
  test,
  type BrowserContext,
  type Locator,
} from "@playwright/test";
import type { Asset, AssetCategory } from "../src/entities/asset/model";
import type { CreatePostBody, PostDetail } from "../src/entities/post/model";

const appUrl = "http://127.0.0.1:6211";
const apiUrl = "http://127.0.0.1:6212";
const sameOrigin = process.env.ASSET_TEST_SAME_ORIGIN === "1";
const imageOrigin = sameOrigin ? appUrl : apiUrl;
const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="green"/></svg>';
const now = "2026-01-01T00:00:00.000Z";
const category = {
  id: 1,
  name: "Test category",
  slug: "test",
  parentId: null,
  sortOrder: 0,
  isVisible: true,
  createdAt: now,
  updatedAt: now,
  children: [],
};
const assetCategory: AssetCategory = {
  id: 1,
  key: "default",
  name: "Default",
  sortOrder: 0,
  isProtected: true,
  createdAt: now,
  updatedAt: now,
};

function files(prefix: string, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    name: `${prefix}-${i}.svg`,
    mimeType: "image/svg+xml",
    buffer: Buffer.from(svg),
  }));
}

async function body(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function mockApi() {
  const calls: string[][] = [];
  const metadata: unknown[] = [];
  const assets: Asset[] = [];
  const posts: PostDetail[] = [];
  const failedImageGets: string[] = [];
  let missingImage: string | undefined;
  let postReads = 0;
  let nextUploadGate: Promise<void> | undefined;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, apiUrl);
    const pathname = url.pathname.replace(/^\/run-\d+(?=\/)/, "");
    response.setHeader("Access-Control-Allow-Origin", appUrl);
    response.setHeader("Access-Control-Allow-Credentials", "true");
    response.setHeader(
      "Access-Control-Allow-Headers",
      "content-type, x-csrf-token",
    );
    response.setHeader(
      "Access-Control-Allow-Methods",
      "GET, POST, PATCH, OPTIONS",
    );
    response.setHeader("Cache-Control", "no-store");
    const json = (data: unknown, status = 200) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(data));
    };
    const paginated = (data: unknown[]) => ({
      data,
      meta: { page: 1, limit: 20, total: data.length, totalPages: 1 },
    });
    if (request.method === "OPTIONS") {
      response.writeHead(204).end();
      return;
    }
    if (pathname === "/auth/me")
      return json({ id: 1, type: "admin", username: "admin" });
    if (pathname === "/auth/csrf-token") return json({ token: "test" });
    if (pathname === "/categories") return json({ categories: [category] });
    if (pathname === "/tags") return json({ tags: [] });
    if (pathname === "/assets/categories")
      return json({ data: [assetCategory] });
    if (pathname === "/assets") return json(paginated(assets));
    if (pathname === "/assets/upload" && request.method === "POST") {
      const form = await new Request(url, {
        method: "POST",
        headers: { "content-type": request.headers["content-type"]! },
        body: new Uint8Array(await body(request)),
      }).formData();
      const uploads = form.getAll("files") as File[];
      calls.push(uploads.map((file) => file.name));
      const uploadGate = nextUploadGate;
      nextUploadGate = undefined;
      await uploadGate;
      metadata.push(
        form.get("metadata") ? JSON.parse(String(form.get("metadata"))) : null,
      );
      if (uploads.length > 5 || calls.length === 2)
        return json({ statusCode: 500, message: "Test batch failed" }, 500);
      const uploaded = uploads.map(
        (file, index): Asset => ({
          id: assets.length + index + 1,
          url: `/uploads/${file.name}`,
          displayName: file.name,
          category: assetCategory,
          mimeType: file.type,
          sizeBytes: file.size,
          createdAt: now,
          width: 24,
          height: 24,
        }),
      );
      assets.push(...uploaded);
      return json({ assets: uploaded }, 201);
    }
    if (pathname.startsWith("/uploads/")) {
      if (
        pathname === missingImage ||
        !assets.some((asset) => asset.url === pathname)
      ) {
        failedImageGets.push(pathname);
        return json({ message: "missing image" }, 404);
      }
      response.writeHead(200, { "Content-Type": "image/svg+xml" }).end(svg);
      return;
    }
    if (pathname === "/admin/posts" && request.method === "POST") {
      const payload = JSON.parse(
        (await body(request)).toString(),
      ) as CreatePostBody;
      const post: PostDetail = {
        id: 1,
        categoryId: 1,
        title: payload.title,
        contentMd: payload.contentMd,
        slug: "asset-test",
        thumbnailUrl: null,
        visibility: "public",
        searchIndexable: true,
        status: payload.status ?? "draft",
        commentStatus: "disabled",
        publishedAt: now,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        summary: null,
        description: null,
        isPinned: false,
        totalPageviews: 0,
        commentCount: 0,
        contentModifiedAt: now,
        tags: [],
        category: {
          id: 1,
          name: category.name,
          slug: category.slug,
          ancestors: [],
        },
      };
      posts.push(post);
      return json({ post }, 201);
    }
    if (pathname === "/admin/posts/1" && request.method === "PATCH") {
      const payload = JSON.parse(
        (await body(request)).toString(),
      ) as CreatePostBody;
      const post = {
        ...posts[0],
        title: payload.title,
        contentMd: payload.contentMd,
        status: payload.status ?? posts[0].status,
      };
      posts[0] = post;
      return json({ post });
    }
    if (pathname === "/admin/posts/1" || pathname === "/posts/asset-test") {
      postReads++;
      return json({ post: posts[0], prevPost: null, nextPost: null });
    }
    if (pathname === "/admin/posts/pinned-count")
      return json({ pinnedCount: 0 });
    if (pathname === "/admin/posts" || pathname === "/posts")
      return json(paginated(posts));
    if (pathname === "/stats/popular") return json({ data: [] });
    if (pathname === "/stats/total-views") return json({ totalPageviews: 0 });
    return json({});
  });
  return {
    server,
    calls,
    metadata,
    assets,
    posts,
    failedImageGets,
    pauseNextUpload() {
      let release!: () => void;
      nextUploadGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    get postReads() {
      return postReads;
    },
    setMissingImage: (url?: string) => {
      missingImage = url;
    },
  };
}

async function expectDecoded(images: Locator, count: number) {
  await expect(images).toHaveCount(count);
  await expect
    .poll(() =>
      images.evaluateAll(async (elements: HTMLImageElement[]) => {
        await Promise.all(
          elements.map(async (image) => {
            image.loading = "eager";
            await image.decode().catch(() => undefined);
          }),
        );
        return elements.map((image) => image.naturalWidth > 0);
      }),
    )
    .toEqual(Array(count).fill(true));
}

async function configureProxy(context: BrowserContext) {
  if (sameOrigin) {
    // Emulate the deployment proxy for browser-facing API routes.
    await context.route(
      (url) =>
        url.origin === appUrl &&
        /^\/(assets|uploads|auth|admin|categories|tags)(\/|$)/.test(
          url.pathname,
        ),
      async (route) => {
        const response = await route.fetch({
          url: route.request().url().replace(appUrl, apiUrl),
        });
        await route.fulfill({ response });
      },
    );
  }
}

test("failed second batch retries only missing uploads, with saved images decoded on requery", async ({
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
    await page.clock.install();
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
      .locator('input[type="file"]')
      .setInputFiles(files("editor", 7));
    const previewImages = page.locator(".markdown-content img");
    await expectDecoded(previewImages, 7);
    expect(
      await previewImages.evaluateAll((elements: HTMLImageElement[]) =>
        elements.every((image) => image.src.startsWith("blob:")),
      ),
    ).toBe(true);
    // An unfinished fence can hide all rendered images for longer than the undo cache TTL.
    const markdown = page.locator('textarea[name="contentMd"]');
    const originalContent = await markdown.inputValue();
    const contentEditor = page.locator(".cm-content");
    const fencedContent = `\`\`\`\n${originalContent}`;
    await contentEditor.fill(fencedContent);
    await expect(markdown).toHaveValue(fencedContent);
    await expect(previewImages).toHaveCount(0);
    await page.clock.fastForward(31_000);
    await contentEditor.fill(originalContent);
    await expect(markdown).toHaveValue(originalContent);
    await expectDecoded(previewImages, 7);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page.getByText("Test batch failed")).toBeVisible();
    expect(api.calls.map((batch) => batch.length)).toEqual([5, 2]);
    expect(api.posts).toHaveLength(0);
    await expectDecoded(previewImages, 7);
    const firstUrls = api.assets.map((asset) => `${imageOrigin}${asset.url}`);
    await expect
      .poll(async () =>
        (
          await previewImages.evaluateAll((elements: HTMLImageElement[]) =>
            elements.map((image) => image.src),
          )
        ).slice(0, 5),
      )
      .toEqual(firstUrls);
    await expectDecoded(previewImages, 7);
    const releaseUpload = api.pauseNextUpload();
    try {
      const editor = page.locator(".cm-content");
      const contentBeforeSave = await editor.innerText();
      await page.getByRole("button", { name: "저장", exact: true }).click();
      await expect.poll(() => api.calls.length).toBe(3);
      await expect(page.locator("form")).toHaveAttribute("inert", "");
      expect(api.posts).toHaveLength(0);
      // The editor cannot receive focus or key input while the successful retry is in flight.
      await editor.evaluate((element: HTMLElement) => element.focus());
      await expect(editor).not.toBeFocused();
      await page.keyboard.insertText("unsubmitted edit");
      expect(await editor.innerText()).toBe(contentBeforeSave);
      await expect(
        page
          .getByRole("button", { name: "이미지 삽입", exact: true })
          .click({ timeout: 1000 }),
      ).rejects.toThrow(/Timeout/);
      await expect(
        page.getByRole("dialog", { name: "이미지 삽입" }),
      ).toHaveCount(0);
    } finally {
      releaseUpload();
    }
    await expect.poll(() => api.posts.length).toBe(1);
    await expect(page).toHaveURL(/\/manage\/posts$/);
    expect(api.calls.map((batch) => batch.length)).toEqual([5, 2, 2]);
    expect(api.calls[1]).toEqual(api.calls[2]);
    const saved = api.posts[0];
    const savedContentMd = saved.contentMd;
    expect(saved.status).toBe("draft");
    expect(saved.contentMd).not.toContain("unsubmitted edit");
    const urls = files("editor", 7).map((file) => `/uploads/${file.name}`);
    expect(
      [...saved.contentMd.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1]),
    ).toEqual(urls);
    await page.goto("/manage/posts/1/edit");
    await expectDecoded(previewImages, 7);
    expect(
      await previewImages.evaluateAll((elements: HTMLImageElement[]) =>
        elements.map((image) => image.src),
      ),
    ).toEqual(urls.map((url) => `${imageOrigin}${url}`));
    // Publish the saved draft through the existing edit flow without re-uploading any image.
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
    await expect(page).toHaveURL(/\/manage\/posts$/);
    expect(api.calls.map((batch) => batch.length)).toEqual([5, 2, 2]);
    await page.goto("/posts/asset-test");
    await expectDecoded(previewImages, 7);
    expect(api.postReads).toBeGreaterThanOrEqual(2);
    expect(
      await previewImages.evaluateAll((elements: HTMLImageElement[]) =>
        elements.map((image) => image.src),
      ),
    ).toEqual(urls.map((url) => `${imageOrigin}${url}`));
    // A GET failure after a successful upload leaves the saved post and upload history intact.
    api.setMissingImage(urls[0]);
    const freshContext = await browser.newContext();
    try {
      await configureProxy(freshContext);
      const freshPage = await freshContext.newPage();
      await freshPage.goto(`${appUrl}/posts/asset-test`);
      const missing = freshPage.locator(".markdown-content img").first();
      await missing.evaluate((image: HTMLImageElement) => {
        image.loading = "eager";
      });
      // Chromium may block a cross-origin JSON 404 response before exposing it to the page.
      await expect.poll(() => api.failedImageGets).toContain(urls[0]);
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
    expect(api.posts[0].contentMd).toBe(savedContentMd);
    expect(api.calls.map((batch) => batch.length)).toEqual([5, 2, 2]);
    api.setMissingImage();
    await page.reload();
    await expectDecoded(previewImages, 7);
    await page.goto("/manage/assets");
    await page.getByRole("button", { name: "업로드", exact: true }).click();
    await page.locator('input[type="file"]').setInputFiles(files("asset", 5));
    await page
      .locator("#asset-upload-panel")
      .getByRole("button", { name: "업로드", exact: true })
      .click();
    await expect.poll(() => api.assets.length).toBe(12);
    expect(api.calls.map((batch) => batch.length)).toEqual([5, 2, 2, 5]);
    expect(api.metadata[3]).toHaveLength(5);
    await expectDecoded(
      page.locator(
        `img[src^="${sameOrigin ? "/uploads/" : apiUrl + "/uploads/"}"]`,
      ),
      12,
    );
  } finally {
    api.server.closeAllConnections();
    await new Promise<void>((resolve) => api.server.close(() => resolve()));
  }
});
