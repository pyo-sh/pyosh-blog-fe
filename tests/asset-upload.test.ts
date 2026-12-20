import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { fetchAssets, uploadAssets } from "../src/entities/asset/api";
import {
  createPendingImage,
  getPendingImageMarkdown,
  getPendingImageIds,
  syncPendingImagesWithContent,
  resolvePreviewContent,
  uploadPendingImages,
} from "../src/features/post-editor/lib/image-handler";
import { clearCsrfToken } from "../src/shared/api/csrf";
import {
  normalizeAssetUrl,
  toCanonicalAssetUrl,
} from "../src/shared/lib/asset-url";
import { renderMarkdown } from "../src/shared/lib/markdown";

const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:5500")
  .trim()
  .replace(/\/+$/, "");
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';
const originalFetch = globalThis.fetch;
const originalXHR = globalThis.XMLHttpRequest;

function mockApi({
  failBatch,
  malformedBatch,
}: { failBatch?: number; malformedBatch?: number } = {}) {
  const calls: string[][] = [];
  const metadata: unknown[] = [];
  const assets: { id: number; url: string }[] = [];

  globalThis.fetch = async (input) => {
    if (input === `${apiUrl}/auth/csrf-token`) {
      return Response.json({ token: "token" });
    }
    assert.equal(input, `${apiUrl}/assets?page=1&limit=20`);
    return Response.json({ data: assets });
  };

  class FakeXHR {
    upload: {
      onprogress?: (event: {
        lengthComputable: boolean;
        loaded: number;
        total: number;
      }) => void;
    } = {};
    withCredentials = false;
    status = 0;
    responseText = "";
    onload?: () => void;

    open(method: string, url: string) {
      assert.equal(method, "POST");
      assert.equal(url, `${apiUrl}/assets/upload`);
    }

    setRequestHeader(name: string, value: string) {
      assert.equal(name, "x-csrf-token");
      assert.equal(value, "token");
    }

    send(data: FormData) {
      assert.equal(this.withCredentials, true);
      const files = data.getAll("files") as File[];
      calls.push(files.map((file) => file.name));
      const rawMetadata = data.get("metadata");
      metadata.push(rawMetadata ? JSON.parse(String(rawMetadata)) : null);
      assert.ok(files.length <= 5);

      if (calls.length === failBatch) {
        this.status = 500;
        this.responseText = JSON.stringify({
          statusCode: 500,
          message: "failed",
        });
      } else {
        const uploaded = files.map((file, index) => ({
          id: assets.length + index + 1,
          url: `/uploads/${file.name}`,
        }));
        assets.push(...uploaded);
        this.status = 201;
        this.responseText = JSON.stringify({
          assets:
            calls.length === malformedBatch
              ? uploaded.map((asset, index) =>
                  index === 0 ? { ...asset, url: "   " } : asset,
                )
              : uploaded,
        });
      }
      queueMicrotask(() => {
        this.upload.onprogress?.({
          lengthComputable: true,
          loaded: 1,
          total: 1,
        });
        this.onload?.();
      });
    }
  }

  globalThis.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;
  return { calls, metadata, assets };
}

afterEach(() => {
  clearCsrfToken();
  globalThis.fetch = originalFetch;
  globalThis.XMLHttpRequest = originalXHR;
});

function pendingFiles(count: number) {
  const images = Array.from({ length: count }, (_, index) =>
    createPendingImage(
      new File([svg], `image-${index}.svg`, { type: "image/svg+xml" }),
    ),
  );
  const content = images
    .map((image) => getPendingImageMarkdown(image.alt, image.id))
    .join("\n\n");
  const pending = new Map(images.map((image) => [image.id, image]));
  return { images, content, pending };
}

function imageSources(html: string) {
  return [...html.matchAll(/<img[^>]*src="([^"]+)"/g)].map((match) => match[1]);
}

for (const [count, sizes] of [
  [5, [5]],
  [6, [5, 1]],
  [11, [5, 5, 1]],
] as const) {
  test(`${count} images upload sequentially in batches of ${sizes}`, async () => {
    const api = mockApi();
    const { images, content, pending } = pendingFiles(count);
    const duplicate = getPendingImageMarkdown("duplicate", images[0].id);
    const result = await uploadPendingImages(
      `${content}\n\n${duplicate}`,
      pending,
    );

    assert.deepEqual(
      api.calls.map((batch) => batch.length),
      sizes,
    );
    assert.deepEqual(
      api.calls.flat(),
      images.map((image) => image.file.name),
    );
    assert.ok(
      [...result.pendingImages.values()].every(
        (image) => image.status === "uploaded",
      ),
    );
    assert.match(result.contentMd, /!\[duplicate\]\(\/uploads\/image-0.svg\)$/);
    assert.doesNotMatch(result.contentMd, /pending-upload:/);
  });
}

test("second batch failure preserves successful URLs and retry uploads only remaining files", async () => {
  const api = mockApi({ failBatch: 2 });
  const { images, content, pending } = pendingFiles(7);
  let current = pending;
  const statusHistory: (typeof pending)[] = [];
  function update(next: typeof pending) {
    current = next;
    statusHistory.push(next);
  }

  const initialPreview = await renderMarkdown(
    resolvePreviewContent(content, current),
    { includeSourceLines: true },
  );
  assert.deepEqual(
    imageSources(initialPreview),
    images.map((image) => image.blobUrl),
  );
  await assert.rejects(uploadPendingImages(content, current, update), /failed/);

  const succeeded = images
    .slice(0, 5)
    .map((image) => current.get(image.id)?.uploadedUrl);
  assert.deepEqual(
    succeeded,
    api.assets.map((asset) => asset.url),
  );
  assert.equal(statusHistory[0].get(images[5].id)?.status, "pending");
  assert.equal(current.get(images[5].id)?.status, "error");
  assert.equal(current.get(images[6].id)?.status, "error");

  const result = await uploadPendingImages(content, current, update);
  assert.deepEqual(
    api.calls.map((batch) => batch.length),
    [5, 2, 2],
  );
  assert.deepEqual(api.calls[1], api.calls[2]);
  assert.deepEqual(
    images
      .slice(0, 5)
      .map((image) => result.pendingImages.get(image.id)?.uploadedUrl),
    succeeded,
  );
  assert.equal(
    result.contentMd,
    images
      .map((image) => `![${image.alt}](/uploads/${image.file.name})`)
      .join("\n\n"),
  );

  const list = await fetchAssets();
  const expected = api.assets.map((asset) => `${apiUrl}${asset.url}`);
  assert.deepEqual(
    list.data.map((asset) => asset.url),
    expected,
  );
  const previewHtml = await renderMarkdown(
    resolvePreviewContent(content, current),
    { includeSourceLines: true },
  );
  assert.deepEqual(imageSources(previewHtml), expected);
  assert.deepEqual(
    imageSources(await renderMarkdown(result.contentMd)),
    expected,
  );
});

test("asset-page upload keeps metadata, progress and canonical URLs", async () => {
  const api = mockApi();
  const { images } = pendingFiles(5);
  const metadata = images.map((image) => ({
    displayName: image.alt,
    categoryId: 1,
  }));
  const progress: number[] = [];
  const uploaded = await uploadAssets(
    images.map((image) => image.file),
    (percent) => progress.push(percent),
    metadata,
  );
  assert.deepEqual(
    api.calls.map((batch) => batch.length),
    [5],
  );
  assert.deepEqual(api.metadata, [metadata]);
  assert.deepEqual(progress, [100]);
  for (const asset of uploaded) {
    assert.equal(toCanonicalAssetUrl(normalizeAssetUrl(asset.url)), asset.url);
  }
});

test("titled duplicate and title-only image references retain their titles", async () => {
  const api = mockApi();
  const { images, pending } = pendingFiles(2);
  const [first, second] = images;
  const content = [
    getPendingImageMarkdown(first.alt, first.id),
    `![copy](pending-upload:${first.id} "caption")`,
    `![single](pending-upload:${second.id} 'another caption')`,
    `![paren](pending-upload:${second.id} (caption))`,
  ].join("\n\n");
  const preview = await renderMarkdown(resolvePreviewContent(content, pending));
  assert.deepEqual(imageSources(preview), [
    first.blobUrl,
    first.blobUrl,
    second.blobUrl,
    second.blobUrl,
  ]);
  assert.match(preview, /title="caption"/);
  assert.match(preview, /title="another caption"/);

  const result = await uploadPendingImages(content, pending);
  assert.deepEqual(api.calls, [[first.file.name, second.file.name]]);
  assert.equal(
    result.contentMd,
    [
      `![${first.alt}](/uploads/${first.file.name})`,
      `![copy](/uploads/${first.file.name} "caption")`,
      `![single](/uploads/${second.file.name} 'another caption')`,
      `![paren](/uploads/${second.file.name} (caption))`,
    ].join("\n\n"),
  );
});

test("a blank canonical URL rejects the batch without marking it uploaded", async () => {
  const api = mockApi({ malformedBatch: 2 });
  const { images, content, pending } = pendingFiles(7);
  let current = pending;
  await assert.rejects(
    uploadPendingImages(content, current, (next) => {
      current = next;
    }),
    /업로드 응답이 올바르지 않습니다/,
  );
  assert.deepEqual(
    api.calls.map((batch) => batch.length),
    [5, 2],
  );
  assert.ok(
    images
      .slice(0, 5)
      .every((image) => current.get(image.id)?.status === "uploaded"),
  );
  for (const image of images.slice(5)) {
    assert.equal(current.get(image.id)?.status, "error");
    assert.equal(current.get(image.id)?.uploadedUrl, undefined);
  }
});

test("pending tokens in prose, image alt text and titles remain literal", async () => {
  mockApi();
  const { images, pending } = pendingFiles(1);
  const [image] = images;
  const token = `pending-upload:${image.id}`;
  const content = `Literal ${token}\n\n![${token}](${token} "${token}")`;
  const result = await uploadPendingImages(content, pending);
  assert.equal(
    result.contentMd,
    `Literal ${token}\n\n![${token}](/uploads/${image.file.name} "${token}")`,
  );
});

test("angle-bracket destinations, balanced alt labels and image references resolve without changing other Markdown", async () => {
  const api = mockApi();
  const { images, pending } = pendingFiles(2);
  const [first, second] = images;
  const token = `pending-upload:${first.id}`;
  const secondToken = `pending-upload:${second.id}`;
  const content = [
    `![original](${token})`,
    `![copy](<${token}> "caption")`,
    `![balanced [alt [nested]]](<${token}>)`,
    `![reference][photo]`,
    `![photo][]`,
    `![photo]`,
    `[photo]: <${secondToken}> "reference title"`,
    `\`![code](${token})\``,
    `[ordinary link](${token})`,
    `![outer ![nested image](${secondToken})](<${token}>)`,
  ].join("\n\n");
  const preview = await renderMarkdown(resolvePreviewContent(content, pending));
  assert.deepEqual(imageSources(preview), [
    first.blobUrl,
    first.blobUrl,
    first.blobUrl,
    second.blobUrl,
    second.blobUrl,
    second.blobUrl,
    first.blobUrl,
  ]);
  const result = await uploadPendingImages(content, pending);
  assert.deepEqual(api.calls, [[first.file.name, second.file.name]]);
  assert.equal(
    result.contentMd,
    [
      `![original](/uploads/${first.file.name})`,
      `![copy](</uploads/${first.file.name}> "caption")`,
      `![balanced [alt [nested]]](</uploads/${first.file.name}>)`,
      `![reference][photo]`,
      `![photo][]`,
      `![photo]`,
      `[photo]: </uploads/${second.file.name}> "reference title"`,
      `\`![code](${token})\``,
      `[ordinary link](${token})`,
      `![outer ![nested image](${secondToken})](</uploads/${first.file.name}>)`,
    ].join("\n\n"),
  );
});

test("entity-encoded destinations are recognized without a literal pending prefix", async () => {
  const api = mockApi();
  const { images, pending } = pendingFiles(1);
  const [image] = images;
  const content = `![encoded](&#112;ending&#45;upload&colon;${image.id})`;
  const result = await uploadPendingImages(content, pending);
  assert.deepEqual(api.calls, [[image.file.name]]);
  assert.equal(result.contentMd, `![encoded](/uploads/${image.file.name})`);
});

test("temporarily fenced pending images retain files without uploading them until restored", async () => {
  const api = mockApi();
  const { images, content, pending } = pendingFiles(1);
  const [image] = images;
  const fenced = `\`\`\`\n${content}`;
  assert.deepEqual(getPendingImageIds(fenced), []);
  const synced = syncPendingImagesWithContent(fenced, pending);
  assert.equal(synced.pendingImages.get(image.id), image);
  assert.equal(synced.removedImages.size, 0);
  const skipped = await uploadPendingImages(fenced, synced.pendingImages);
  assert.equal(skipped.contentMd, fenced);
  assert.deepEqual(api.calls, []);

  const result = await uploadPendingImages(content, synced.pendingImages);
  assert.deepEqual(api.calls, [[image.file.name]]);
  assert.equal(
    result.contentMd,
    `![${image.alt}](/uploads/${image.file.name})`,
  );
});

test("rendered pending images with missing local files reject before any upload", async () => {
  const api = mockApi();
  const { images, content, pending } = pendingFiles(2);
  pending.delete(images[1].id);
  await assert.rejects(
    uploadPendingImages(content, pending),
    /임시 이미지 파일을 찾을 수 없습니다/,
  );
  assert.deepEqual(api.calls, []);
});
