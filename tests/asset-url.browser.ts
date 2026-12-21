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
const proxyPrefix = process.env.ASSET_TEST_PROXY_PREFIX;
const sameOrigin = proxyPrefix !== undefined;
const imageBase = proxyPrefix ?? apiUrl;
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jSwoAAAAASUVORK5CYII=",
  "base64",
);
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
    name: `${prefix}-${i}.png`,
    mimeType: "image/png",
    buffer: png,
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
  let failNextUpload = false;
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
      metadata.push(
        form.get("metadata") ? JSON.parse(String(form.get("metadata"))) : null,
      );
      if (failNextUpload || uploads.length > 5) {
        failNextUpload = false;
        return json({ statusCode: 500, message: "Test upload failed" }, 500);
      }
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
      response.writeHead(200, { "Content-Type": "image/png" }).end(png);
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
        thumbnailUrl: payload.thumbnailUrl ?? null,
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
        thumbnailUrl: payload.thumbnailUrl ?? null,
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
    get postReads() {
      return postReads;
    },
    failUpload: () => {
      failNextUpload = true;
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
        url.pathname.startsWith(proxyPrefix ?? "") &&
        /^\/(assets|uploads|auth|admin|categories|tags)(\/|$)/.test(
          url.pathname.slice(proxyPrefix?.length ?? 0),
        ),
      async (route) => {
        const response = await route.fetch({
          url: route.request().url().replace(`${appUrl}${proxyPrefix}`, apiUrl),
        });
        await route.fulfill({ response });
      },
    );
  }
}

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
      .locator('input[type="file"]')
      .setInputFiles(files("editor", 1));
    const previewImages = page.locator(".markdown-content img");
    await expectDecoded(previewImages, 1);
    await expect(previewImages.first()).toHaveAttribute("src", /^blob:/);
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
    await page.getByRole("button", { name: "업로드", exact: true }).click();
    await page.locator('input[type="file"]').setInputFiles(files("asset", 5));
    await page
      .locator("#asset-upload-panel")
      .getByRole("button", { name: "업로드", exact: true })
      .click();
    await expect.poll(() => api.assets.length).toBe(6);
    expect(api.calls.map((batch) => batch.length)).toEqual([1, 5]);
    expect(api.metadata[1]).toHaveLength(5);
    await expectDecoded(page.locator(`img[src^="${imageBase}/uploads/"]`), 6);
    api.failUpload();
    await page.locator('input[type="file"]').setInputFiles(files("failed", 1));
    await page
      .locator("#asset-upload-panel")
      .getByRole("button", { name: "업로드", exact: true })
      .click();
    await expect(page.getByText("Test upload failed")).toBeVisible();
    expect(api.calls.map((batch) => batch.length)).toEqual([1, 5, 1]);
    expect(api.assets).toHaveLength(6);
    expect(api.failedImageGets).not.toContain("/uploads/failed-0.png");
  } finally {
    api.server.closeAllConnections();
    await new Promise<void>((resolve) => api.server.close(() => resolve()));
  }
});
