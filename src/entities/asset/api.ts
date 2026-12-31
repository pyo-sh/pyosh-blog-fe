import type {
  Asset,
  AssetCategory,
  AssetListParams,
  AssetUploadMetadata,
  UploadedAsset,
  TemporaryAsset,
  UpdateAssetBody,
  UploadAssetsResponse,
} from "./model";
import type { PaginatedResponse } from "@shared/api";
import {
  ApiResponseError,
  type ApiError,
  clientFetch,
  clientMutate,
  getCsrfToken,
  handleManageAuthBoundaryFailure,
} from "@shared/api";
import { PUBLIC_API_URL } from "@shared/config/public-api-url";
import { normalizeAssetUrl, toCanonicalAssetUrl } from "@shared/lib/asset-url";
import { awaitWithAbort } from "@shared/lib/await-with-abort";

/** Editor attachments never fall back to the permanent management endpoint. */
export async function uploadTemporaryAsset(
  file: File,
  attachmentId: string,
  options: {
    signal: AbortSignal;
    onProgress?: (percent: number) => void;
    metadata?: AssetUploadMetadata;
  },
): Promise<TemporaryAsset> {
  options.signal.throwIfAborted();
  const csrfToken = await awaitWithAbort(getCsrfToken(), options.signal);
  options.signal.throwIfAborted();

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const cleanup = () => options.signal.removeEventListener("abort", abort);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        options.onProgress?.(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onabort = () => {
      cleanup();
      reject(new DOMException("전송이 취소됐습니다.", "AbortError"));
    };
    xhr.onerror = () => {
      cleanup();
      reject(
        new Error(
          "첨부 전송 중 네트워크 오류가 발생했습니다. 같은 파일을 재시도하세요.",
        ),
      );
    };
    xhr.timeout = 120_000;
    xhr.ontimeout = () => {
      cleanup();
      reject(
        new Error("첨부 전송 시간이 초과됐습니다. 같은 파일을 재시도하세요."),
      );
    };
    xhr.onload = () => {
      cleanup();
      try {
        let data;
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          data = undefined;
        }
        if (xhr.status < 200 || xhr.status >= 300) {
          handleManageAuthBoundaryFailure(xhr.status);
          reject(
            new ApiResponseError({
              statusCode: xhr.status,
              message:
                typeof data?.message === "string" && data.message.trim()
                  ? data.message
                  : `첨부 전송 실패 (HTTP ${xhr.status})`,
              code: typeof data?.code === "string" ? data.code : undefined,
            }),
          );

          return;
        }
        const asset = data?.assets?.[0] as TemporaryAsset | undefined;
        const url =
          typeof asset?.url === "string" ? toCanonicalAssetUrl(asset.url) : "";
        if (
          data?.assets?.length !== 1 ||
          !asset ||
          !Number.isSafeInteger(asset.id) ||
          asset.id <= 0 ||
          !asset.category ||
          !Number.isSafeInteger(asset.category.id) ||
          typeof asset.category.name !== "string" ||
          typeof asset.mimeType !== "string" ||
          !Number.isFinite(asset.sizeBytes) ||
          asset.attachmentId !== attachmentId ||
          !/^\/uploads\/[^\s<>?#]+$/.test(url) ||
          url.split("/").some((part) => [".", ".."].includes(part)) ||
          (asset.retentionStatus !== "temporary" &&
            asset.retentionStatus !== "permanent") ||
          (asset.retentionStatus === "temporary"
            ? typeof asset.expiresAt !== "string" ||
              !Number.isFinite(Date.parse(asset.expiresAt))
            : asset.expiresAt !== null)
        )
          throw new Error("첨부 응답의 ID·주소·보존 상태가 올바르지 않습니다.");
        resolve({ ...asset, url });
      } catch (error) {
        reject(
          error instanceof Error
            ? error
            : new Error("첨부 응답을 읽을 수 없습니다."),
        );
      }
    };
    xhr.open("POST", `${PUBLIC_API_URL}/assets/upload/temporary`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("x-csrf-token", csrfToken);
    options.signal.addEventListener("abort", abort, { once: true });
    const form = new FormData();
    form.append("files", file);
    form.append(
      "metadata",
      JSON.stringify([{ ...options.metadata, attachmentId }]),
    );
    xhr.send(form);
    if (options.signal.aborted) abort();
  });
}

export async function fetchAssets(
  pageOrParams: number | AssetListParams = 1,
  limit = 20,
): Promise<PaginatedResponse<Asset>> {
  const params =
    typeof pageOrParams === "number"
      ? { page: pageOrParams, limit }
      : pageOrParams;
  const searchParams = new URLSearchParams();
  searchParams.set("page", String(params.page ?? 1));
  searchParams.set("limit", String(params.limit ?? 20));
  if (params.categoryId) {
    searchParams.set("categoryId", String(params.categoryId));
  }
  if (params.q?.trim()) {
    searchParams.set("q", params.q.trim());
  }

  const response = await clientFetch<PaginatedResponse<Asset>>(
    `/assets?${searchParams.toString()}`,
  );

  return {
    ...response,
    data: response.data.map(normalizeAsset),
  };
}

export async function uploadAssets(
  files: File[],
  onProgress?: (percent: number) => void,
  metadata: AssetUploadMetadata[] = [],
): Promise<UploadedAsset[]> {
  const formData = new FormData();

  files.forEach((file) => {
    formData.append("files", file);
  });
  if (metadata.length > 0) {
    formData.append("metadata", JSON.stringify(metadata));
  }

  const csrfToken = await getCsrfToken();

  return new Promise<UploadedAsset[]>((resolve, reject) => {
    const xhr = new XMLHttpRequest();

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const data = JSON.parse(xhr.responseText) as UploadAssetsResponse;
          resolve(data.assets);
        } catch {
          reject(new Error("응답을 파싱할 수 없습니다."));
        }

        return;
      }

      const fallback: ApiError = {
        statusCode: xhr.status,
        message: xhr.statusText,
      };
      handleManageAuthBoundaryFailure(xhr.status);

      try {
        const error: ApiError = JSON.parse(xhr.responseText) as ApiError;
        reject(new ApiResponseError(error));
      } catch {
        reject(new ApiResponseError(fallback));
      }
    };

    xhr.onerror = () => {
      reject(new Error("업로드 중 네트워크 오류가 발생했습니다."));
    };

    xhr.open("POST", `${PUBLIC_API_URL}/assets/upload`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("x-csrf-token", csrfToken);
    xhr.send(formData);
  });
}

export async function fetchAssetCategories(): Promise<AssetCategory[]> {
  const response = await clientFetch<{ data: AssetCategory[] }>(
    "/assets/categories",
    { signal: AbortSignal.timeout(15_000) },
  );

  return response.data;
}

export async function createAssetCategory(
  name: string,
): Promise<AssetCategory> {
  return clientMutate<AssetCategory>("/assets/categories", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

export async function updateAssetCategory(
  id: number,
  body: { name?: string; sortOrder?: number },
): Promise<AssetCategory> {
  return clientMutate<AssetCategory>(`/assets/categories/${id}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

export async function deleteAssetCategory(id: number): Promise<void> {
  await clientMutate<void>(`/assets/categories/${id}`, {
    method: "DELETE",
  });
}

export async function updateAsset(
  id: number,
  body: UpdateAssetBody,
): Promise<Asset> {
  const asset = await clientMutate<Asset>(`/assets/${id}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });

  return normalizeAsset(asset);
}

export async function updateAssetsCategory(
  ids: number[],
  categoryId: number,
): Promise<void> {
  await clientMutate<void>("/assets/bulk/category", {
    method: "PATCH",
    body: JSON.stringify({ ids, categoryId }),
  });
}

export async function deleteAsset(id: number): Promise<void> {
  await clientMutate<void>(`/assets/${id}`, {
    method: "DELETE",
  });
}

export async function deleteAssets(ids: number[]): Promise<void> {
  await clientMutate<void>("/assets/bulk", {
    method: "DELETE",
    body: JSON.stringify({ ids }),
  });
}

function normalizeAsset<T extends UploadedAsset>(asset: T): T {
  return {
    ...asset,
    url: normalizeAssetUrl(asset.url),
  };
}
