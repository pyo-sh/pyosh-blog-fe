import { createServer, type IncomingMessage } from "node:http";
import { expect, type BrowserContext, type Locator } from "@playwright/test";
import type { Asset, AssetCategory } from "../src/entities/asset/model";
import type { CreatePostBody, PostDetail } from "../src/entities/post/model";

export const appUrl = "http://127.0.0.1:6211";
export const apiUrl = "http://127.0.0.1:6212";
const proxyPrefix = process.env.ASSET_TEST_PROXY_PREFIX;
const sameOrigin = proxyPrefix !== undefined;
export const imageBase = proxyPrefix ?? apiUrl;
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jSwoAAAAASUVORK5CYII=",
  "base64",
);
const now = "2026-01-01T00:00:00.000Z";
export const category = {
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

export function files(prefix: string, count: number) {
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

export function mockApi(
  options: {
    delayMs?: number;
    uploadDelayMs?: (name: string) => number;
    saveDelayMs?: number;
    failNames?: Set<string>;
    temporaryStatus?: number;
    temporaryCode?: string;
  } = {},
) {
  const calls: string[][] = [];
  const metadata: unknown[] = [];
  const assets: Asset[] = [];
  const posts: PostDetail[] = [];
  const savePayloads: CreatePostBody[] = [];
  const failedImageGets: string[] = [];
  let missingImage: string | undefined;
  let postReads = 0;
  let failNextUpload = false;
  let failNextSave = false;
  let active = 0;
  let maxActive = 0;
  let saveAttempts = 0;
  let heldSave: Promise<void> | undefined;
  let invalidReference:
    | { field: "thumbnailUrl" | "contentMd"; url: string }
    | undefined;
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
      return json({
        data: [
          assetCategory,
          { ...assetCategory, id: 2, key: "thumbnail", name: "Thumbnail" },
        ],
      });
    if (pathname === "/assets")
      return json(
        paginated(
          assets.filter(
            (asset) =>
              !(asset as Asset & { retentionStatus?: string })
                .retentionStatus ||
              (asset as Asset & { retentionStatus?: string })
                .retentionStatus === "permanent",
          ),
        ),
      );
    if (
      ["/assets/upload", "/assets/upload/temporary"].includes(pathname) &&
      request.method === "POST"
    ) {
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
      if (pathname.endsWith("/temporary")) {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) =>
          setTimeout(
            resolve,
            options.uploadDelayMs?.(uploads[0].name) ??
              (options.delayMs ?? 0) + (calls.length % 3) * 30,
          ),
        );
        active--;
        if (options.temporaryStatus)
          return json(
            {
              statusCode: options.temporaryStatus,
              message: "temporary endpoint unavailable",
              code: options.temporaryCode,
            },
            options.temporaryStatus,
          );
        if (options.failNames?.has(uploads[0].name)) {
          options.failNames.delete(uploads[0].name);
          return json({ statusCode: 500, message: "retry this file" }, 500);
        }
      }
      if (failNextUpload || uploads.length > 5) {
        failNextUpload = false;
        return json({ statusCode: 500, message: "Test upload failed" }, 500);
      }
      const temporary = pathname.endsWith("/temporary");
      const parsedMetadata = form.get("metadata")
        ? JSON.parse(String(form.get("metadata")))
        : [];
      const uploaded = uploads.map(
        (file, index): Asset => ({
          id: assets.length + index + 1,
          ...(temporary
            ? {
                attachmentId: parsedMetadata[index]?.attachmentId,
                retentionStatus: "temporary",
                expiresAt: new Date(Date.now() + 72 * 3600000).toISOString(),
              }
            : {}),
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
      saveAttempts++;
      const payload = JSON.parse(
        (await body(request)).toString(),
      ) as CreatePostBody;
      savePayloads.push(payload);
      const gate = heldSave;
      heldSave = undefined;
      await gate;
      await new Promise((resolve) =>
        setTimeout(resolve, options.saveDelayMs ?? 0),
      );
      if (invalidReference) {
        const reference = invalidReference;
        invalidReference = undefined;
        return json(
          {
            statusCode: 409,
            message: "thumbnail expired",
            code: "ASSET_REFERENCE_UNAVAILABLE",
            invalidReferences: [{ ...reference, reason: "expired" }],
          },
          409,
        );
      }
      if (failNextSave) {
        failNextSave = false;
        return json({ statusCode: 500, message: "post save failed" }, 500);
      }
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
      assets.forEach((asset) =>
        Object.assign(asset, { retentionStatus: "permanent", expiresAt: null }),
      );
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
    get maxActive() {
      return maxActive;
    },
    get saveAttempts() {
      return saveAttempts;
    },
    rejectBody: (url: string) => {
      invalidReference = { field: "contentMd", url };
    },
    rejectThumbnail: (url: string) => {
      invalidReference = { field: "thumbnailUrl", url };
    },
    holdSave: () => {
      let release!: () => void;
      heldSave = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    failSave: () => {
      failNextSave = true;
    },
    calls,
    metadata,
    savePayloads,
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

export async function expectDecoded(images: Locator, count: number) {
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

export async function configureProxy(context: BrowserContext) {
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
