import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import next from "next";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PostDetail, PublishedPostListItem } from "@entities/post";
import { PostCard } from "@features/post-list/ui/post-card";
import { PostListItem } from "@features/post-list/ui/post-list-item";

const cases = [
  {
    slug: "both",
    summary: "이번 달에 배운 세 가지",
    description: "개발 회고 및 도구 소개",
    metadata: "개발 회고 및 도구 소개",
  },
  {
    slug: "summary-only",
    summary: "  요약만 입력  ",
    description: null,
    metadata: "요약만 입력",
  },
  {
    slug: "description-only",
    summary: " \n ",
    description: "검색엔진 설명만 입력",
    metadata: "검색엔진 설명만 입력",
  },
  {
    slug: "neither",
    summary: "",
    description: "  ",
    metadata: "본문에서 가져온 설명",
  },
];

const posts = cases.map(
  ({ slug, summary, description }, index) =>
    ({
      id: index + 1,
      slug,
      title: `테스트 글 ${slug}`,
      summary,
      description,
      contentMd: "**본문에서 가져온 설명**",
      categoryId: 1,
      category: { id: 1, name: "테스트", slug: "test", ancestors: [] },
      thumbnailUrl: null,
      visibility: "public",
      searchIndexable: true,
      status: "published",
      commentStatus: "disabled",
      publishedAt: "2026-01-01T00:00:00Z",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      deletedAt: null,
      isPinned: false,
      totalPageviews: 0,
      commentCount: 0,
      contentModifiedAt: null,
      tags: [],
    }) satisfies PostDetail & PublishedPostListItem,
);

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

test("public detail summary and metadata follow their respective fields", async (t) => {
  const api = createServer((request, response) => {
    const path = new URL(request.url!, "http://localhost").pathname;
    const post = posts.find((item) => path === `/posts/${item.slug}`);
    const endpoints: Record<string, unknown> = {
      "/posts": {
        data: posts,
        meta: { page: 1, limit: 10, total: posts.length, totalPages: 1 },
      },
      "/categories": { categories: [] },
      "/tags": { tags: [] },
      "/stats/popular": { data: [] },
      "/stats/total-views": { totalPageviews: 0 },
    };
    const data = post
      ? { post, prevPost: null, nextPost: null }
      : endpoints[path];
    response.writeHead(data ? 200 : 404, {
      "Content-Type": "application/json",
    });
    response.end(
      JSON.stringify(data ?? { statusCode: 404, message: "Not found" }),
    );
  });
  const apiUrl = await listen(api);
  t.after(() => close(api));

  const previousApiUrl = process.env.API_URL;
  process.env.API_URL = apiUrl;
  t.after(() => {
    if (previousApiUrl === undefined) {
      delete process.env.API_URL;
    } else {
      process.env.API_URL = previousApiUrl;
    }
  });

  const app = next({ dev: false, hostname: "127.0.0.1" });
  await app.prepare();
  t.after(() => app.close());
  const server = createServer(app.getRequestHandler());
  const baseUrl = await listen(server);
  t.after(() => close(server));

  for (const [index, example] of cases.entries()) {
    await t.test(example.slug, async () => {
      const post = posts[index];
      for (const Component of [PostCard, PostListItem]) {
        const { document } = parseHTML(
          renderToStaticMarkup(createElement(Component, { post })),
        );
        assert.equal(
          document.querySelector("article p")?.textContent?.trim() ?? "",
          example.summary.trim(),
        );
      }

      const response = await fetch(`${baseUrl}/posts/${example.slug}`);
      assert.equal(response.status, 200);
      const { document } = parseHTML(await response.text());
      const header = document.querySelector("article header");
      assert.ok(header);
      assert.equal(header.querySelector("h1")?.textContent, post.title);

      if (example.summary.trim()) {
        assert.equal(
          header.querySelector("p")?.textContent?.trim(),
          example.summary.trim(),
        );
      } else {
        assert.equal(header.querySelector("p"), null);
      }
      if (
        example.description?.trim() &&
        example.description.trim() !== example.summary.trim()
      ) {
        assert.ok(!header.textContent?.includes(example.description.trim()));
      }
      assert.equal(
        document.head
          .querySelector('meta[name="description"]')
          ?.getAttribute("content"),
        example.metadata,
      );
      assert.equal(
        document.head
          .querySelector('meta[property="og:description"]')
          ?.getAttribute("content"),
        example.metadata,
      );
      assert.equal(
        document.head
          .querySelector('meta[name="twitter:description"]')
          ?.getAttribute("content"),
        example.metadata,
      );
    });
  }
});
