import {
  imageDestinations,
  replaceDestinations,
  incompleteOwnedImageIds,
} from "./image-destinations";
import type {
  AssetUploadMetadata,
  TemporaryAsset,
} from "@entities/asset/model";
import { uploadTemporaryAsset } from "@entities/asset/api";
import { ApiResponseError } from "@shared/api/types";

export const MAX_PENDING_IMAGE_SIZE = 10 * 1024 * 1024;
export const ACCEPTED_PENDING_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/svg+xml",
]);
export const PENDING_IMAGE_PREFIX = "pending-upload:";
export type PendingImageStatus =
  | "pending"
  | "uploading"
  | "waiting"
  | "uploaded"
  | "error"
  | "canceled";
export interface PendingImage {
  id: string;
  file?: File;
  alt: string;
  blobUrl: string;
  status: PendingImageStatus;
  progress: number;
  kind: "body" | "thumbnail";
  metadata?: AssetUploadMetadata;
  asset?: TemporaryAsset;
  uploadedUrl?: string;
  errorMessage?: string;
  requiresReselection?: boolean;
}
export function getPendingImageMarkdown(alt: string, id: string): string {
  return `![${alt}](${PENDING_IMAGE_PREFIX}${id})`;
}
export function getPendingImageIds(source: string): string[] {
  if (!mightContainMarker(source)) return [];

  return imageDestinations(source).flatMap(({ url }) =>
    url.startsWith(PENDING_IMAGE_PREFIX)
      ? [url.slice(PENDING_IMAGE_PREFIX.length)]
      : [],
  );
}
function mightContainMarker(source: string): boolean {
  // Entity/backslash spellings may decode to the marker scheme.
  return source.includes(PENDING_IMAGE_PREFIX) || /[&\\]/.test(source);
}
export function validatePendingImageFile(file: File): string | null {
  if (!ACCEPTED_PENDING_IMAGE_TYPES.has(file.type))
    return `지원하지 않는 파일 형식입니다: ${file.name}`;
  if (file.size > MAX_PENDING_IMAGE_SIZE)
    return `10MB를 초과하는 파일은 업로드할 수 없습니다: ${file.name}`;

  return null;
}
export function resolvedImageChanges(
  source: string,
  images: ReadonlyMap<string, PendingImage>,
) {
  if (
    !mightContainMarker(source) ||
    ![...images.values()].some((image) => image.uploadedUrl)
  )
    return [];

  return imageDestinations(source).flatMap(({ from, to, url }) => {
    if (!url.startsWith(PENDING_IMAGE_PREFIX)) return [];
    const image = images.get(url.slice(PENDING_IMAGE_PREFIX.length));

    return image?.uploadedUrl ? [{ from, to, insert: image.uploadedUrl }] : [];
  });
}
export function resolvePreviewContent(
  source: string,
  images: ReadonlyMap<string, PendingImage>,
): string {
  if (!images.size || !mightContainMarker(source)) return source;

  return replaceDestinations(
    source,
    imageDestinations(source).flatMap(({ from, to, url }) => {
      const image = images.get(url.slice(PENDING_IMAGE_PREFIX.length));
      const preview =
        url.startsWith(PENDING_IMAGE_PREFIX) &&
        (image?.uploadedUrl || image?.blobUrl);

      return preview ? [{ from, to, insert: preview }] : [];
    }),
  );
}
export function unresolvedImageIds(
  source: string,
  images: ReadonlyMap<string, PendingImage>,
): string[] {
  const ids = new Set(getPendingImageIds(source));
  // Keep owned attachments through incomplete syntax/fences, with no time-based eviction.
  for (const id of incompleteOwnedImageIds(
    source,
    [...images.values()]
      .filter((image) => image.kind === "body")
      .map((image) => image.id),
  ))
    ids.add(id);

  return [...ids];
}

type Upload = typeof uploadTemporaryAsset;
const delay = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const aborted = () => {
      clearTimeout(timer);
      reject(new DOMException("취소", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", aborted);
      resolve();
    }, ms);
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) aborted();
  });

/** One document owns this queue, including thumbnail uploads. */
export class AttachmentQueue {
  private images = new Map<string, PendingImage>();
  private listeners = new Set<() => void>();
  private requests = new Map<string, AbortController>();
  private active = 0;
  private disposed = false;
  constructor(
    private upload: Upload = uploadTemporaryAsset,
    private resolveCategory?: (kind: PendingImage["kind"]) => Promise<number>,
  ) {}

  activate() {
    this.disposed = false;
    this.images = new Map(
      [...this.images].map(([id, image]) => [
        id,
        image.file && !image.blobUrl
          ? { ...image, blobUrl: URL.createObjectURL(image.file) }
          : image,
      ]),
    );
    this.pump();
  }

  getSnapshot = () => this.images;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  };

  add(
    file: File,
    kind: PendingImage["kind"] = "body",
    metadata?: AssetUploadMetadata,
  ): PendingImage {
    const error = validatePendingImageFile(file);
    if (error) throw new Error(error);
    const image: PendingImage = {
      id: crypto.randomUUID(),
      file,
      kind,
      metadata,
      alt: file.name.replace(/\.[^./\\]+$/, "").trim() || "이미지",
      blobUrl: URL.createObjectURL(file),
      status: "pending",
      progress: 0,
    };
    this.images = new Map(this.images).set(image.id, image);
    this.listeners.forEach((listener) => listener());
    // Caller inserts the marker before any result can arrive.
    queueMicrotask(() => this.pump());

    return image;
  }

  retry(id: string) {
    const image = this.images.get(id);
    if (
      !image?.file ||
      image.requiresReselection ||
      !["error", "canceled"].includes(image.status) ||
      this.requests.has(id)
    )
      return;
    this.update(id, {
      status: "pending",
      errorMessage: undefined,
      progress: 0,
    });
    this.pump();
  }

  cancel(id: string) {
    const image = this.images.get(id);
    if (!image || image.status === "uploaded") return;
    this.update(id, {
      status: "canceled",
      errorMessage: "전송을 취소했습니다. 재시도하거나 제거하세요.",
    });
    this.requests.get(id)?.abort();
  }

  remove(id: string) {
    const image = this.images.get(id);
    if (!image || (!image.file && !image.blobUrl)) return;
    if (image.status === "uploaded") return; // retain URL for undo; never delete the server asset
    this.cancel(id);
    if (image.blobUrl) URL.revokeObjectURL(image.blobUrl);
    this.update(id, {
      file: undefined,
      blobUrl: "",
      requiresReselection: true,
      errorMessage:
        "제거한 첨부입니다. 파일을 다시 선택하거나 marker를 제거하세요.",
    });
  }

  reconcile(source: string, thumbnailId: string | null) {
    if (!this.images.size) return;
    const activeIds = new Set(getPendingImageIds(source));
    for (const [id, image] of this.images) {
      if (
        image.status === "uploaded" ||
        (image.status === "canceled" && !image.file)
      )
        continue;
      if (
        image.kind === "body"
          ? !source.includes(PENDING_IMAGE_PREFIX + id) && !activeIds.has(id)
          : id !== thumbnailId
      )
        this.remove(id);
    }
  }

  dispose() {
    this.disposed = true;
    this.requests.forEach((controller) => controller.abort());
    this.images = new Map(
      [...this.images].map(([id, image]) => {
        if (image.blobUrl) URL.revokeObjectURL(image.blobUrl);

        return [
          id,
          {
            ...image,
            blobUrl: "",
            status: ["uploading", "waiting"].includes(image.status)
              ? ("pending" as const)
              : image.status,
          },
        ];
      }),
    );
    this.listeners.clear();
  }

  private update(id: string, patch: Partial<PendingImage>) {
    const current = this.images.get(id);
    if (!current || this.disposed) return;
    this.images = new Map(this.images).set(id, { ...current, ...patch });
    this.listeners.forEach((listener) => listener());
  }

  private pump() {
    if (this.disposed) return;
    for (const image of this.images.values()) {
      if (this.active >= 3) break;
      if (image.status !== "pending" || this.requests.has(image.id)) continue;
      void this.send(image);
    }
  }

  private async send(image: PendingImage) {
    if (!image.file) return;
    const controller = new AbortController();
    this.requests.set(image.id, controller);
    this.active++;
    const current = () =>
      !this.disposed &&
      !controller.signal.aborted &&
      this.requests.get(image.id) === controller;
    this.update(image.id, { status: "uploading" });
    try {
      const metadata = { ...image.metadata };
      if (metadata.categoryId === undefined && this.resolveCategory) {
        metadata.categoryId = await this.resolveCategory(image.kind);
        if (!current()) return;
        this.update(image.id, { metadata });
      }
      let asset: TemporaryAsset | undefined;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          asset = await this.upload(image.file, image.id, {
            signal: controller.signal,
            metadata,
            onProgress: (progress) => {
              if (current()) this.update(image.id, { progress });
            },
          });
          break;
        } catch (error) {
          if (!current()) return;
          if (
            !(error instanceof ApiResponseError) ||
            error.code !== "ASSET_UPLOAD_IN_PROGRESS" ||
            attempt === 3
          )
            throw error;
          this.update(image.id, {
            status: "waiting",
            errorMessage:
              "서버에서 처리 중입니다. 잠시 후 같은 첨부를 확인합니다.",
          });
          await delay(500 * (attempt + 1), controller.signal);
          if (current())
            this.update(image.id, {
              status: "uploading",
              errorMessage: undefined,
            });
        }
      }
      if (!asset || !current()) return;
      if (image.blobUrl) URL.revokeObjectURL(image.blobUrl);
      this.update(image.id, {
        status: "uploaded",
        asset,
        uploadedUrl: asset.url,
        file: undefined,
        blobUrl: "",
        progress: 100,
        errorMessage: undefined,
      });
    } catch (error) {
      if (!current()) return;
      const code = error instanceof ApiResponseError ? error.code : undefined;
      const requiresReselection =
        code === "ASSET_UPLOAD_KEY_CONFLICT" || code === "ASSET_UPLOAD_EXPIRED";
      const message =
        code === "ASSET_UPLOAD_KEY_CONFLICT"
          ? "첨부 ID가 다른 파일과 충돌했습니다. 새 파일 첨부로 다시 선택하세요."
          : code === "ASSET_UPLOAD_EXPIRED"
            ? "첨부가 만료됐습니다. 파일을 새로 첨부하세요."
            : error instanceof Error
              ? error.message
              : "이미지 전송에 실패했습니다.";
      this.update(image.id, {
        status: "error",
        errorMessage: message,
        requiresReselection,
      });
    } finally {
      this.active--;
      if (this.requests.get(image.id) === controller)
        this.requests.delete(image.id);
      this.pump();
    }
  }
}
