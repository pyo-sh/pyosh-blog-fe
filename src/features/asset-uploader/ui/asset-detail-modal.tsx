"use client";

import { type ReactNode, useEffect, useState } from "react";
import { Icon } from "@iconify/react/offline";
import closeCircleLinear from "@iconify-icons/solar/close-circle-linear";
import codeSquareLinear from "@iconify-icons/solar/code-square-linear";
import linkMinimalistic2Linear from "@iconify-icons/solar/link-minimalistic-2-linear";
import trashBinMinimalisticLinear from "@iconify-icons/solar/trash-bin-minimalistic-linear";
import type { Asset, AssetCategory } from "@entities/asset";
import {
  buildAssetMarkdown,
  formatAssetDate,
  formatAssetFileSize,
  formatAssetResolution,
  getAssetCategoryTone,
  getAssetDisplayName,
  getAssetFilename,
} from "@entities/asset";
import { cn } from "@shared/lib/style-utils";
import { DropSelect, Modal } from "@shared/ui/libs";

interface AssetDetailModalProps {
  embedded?: boolean;
  assets: Asset[];
  categories: AssetCategory[];
  assetId: number | null;
  copiedType: "url" | "markdown" | null;
  isSavingMetadata: boolean;
  onClose: () => void;
  onCopy: (asset: Asset, type: "url" | "markdown") => void;
  onUpdateMetadata: (
    asset: Asset,
    metadata: { displayName: string | null; categoryId: number },
  ) => void;
  onRequestDelete: (asset: Asset) => void;
  onSelectAsset: (assetId: number) => void;
}

export function AssetDetailModal({
  embedded = false,
  assets,
  categories,
  assetId,
  copiedType,
  isSavingMetadata,
  onClose,
  onCopy,
  onUpdateMetadata,
  onRequestDelete,
  onSelectAsset,
}: AssetDetailModalProps) {
  const [displayNameDraft, setDisplayNameDraft] = useState("");
  const [categoryIdDraft, setCategoryIdDraft] = useState<number | null>(null);
  const currentIndex = assets.findIndex((asset) => asset.id === assetId);
  const asset = currentIndex >= 0 ? assets[currentIndex] : null;
  const prevAsset = currentIndex > 0 ? assets[currentIndex - 1] : null;
  const nextAsset =
    currentIndex >= 0 && currentIndex < assets.length - 1
      ? assets[currentIndex + 1]
      : null;
  const persistedAssetId = asset?.id ?? null;
  const persistedDisplayName = asset?.displayName ?? "";
  const persistedCategoryId = asset?.category.id ?? null;
  const selectedCategoryId =
    categories.find(({ id }) => id === categoryIdDraft)?.id ??
    categories.find(({ id }) => id === persistedCategoryId)?.id ??
    null;
  const isMetadataChanged =
    asset !== null &&
    (displayNameDraft.trim() !== persistedDisplayName ||
      selectedCategoryId !== persistedCategoryId);

  useEffect(() => {
    if (!asset || embedded) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        (event.target instanceof HTMLElement &&
          event.target.closest(
            "input, textarea, [contenteditable], [role='option']",
          ))
      ) {
        return;
      }

      if (event.key === "ArrowLeft" && prevAsset) {
        event.preventDefault();
        onSelectAsset(prevAsset.id);
      }

      if (event.key === "ArrowRight" && nextAsset) {
        event.preventDefault();
        onSelectAsset(nextAsset.id);
      }
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [asset, embedded, nextAsset, onSelectAsset, prevAsset]);

  useEffect(() => {
    setDisplayNameDraft(persistedDisplayName);
  }, [persistedAssetId, persistedDisplayName]);

  useEffect(() => {
    setCategoryIdDraft(persistedCategoryId);
  }, [persistedAssetId, persistedCategoryId]);

  useEffect(() => {
    setCategoryIdDraft((draft) =>
      draft !== null && !categories.some(({ id }) => id === draft)
        ? persistedCategoryId
        : draft,
    );
  }, [categories, persistedCategoryId]);

  if (!asset) {
    return null;
  }

  const detail = (
    <section
      aria-label="에셋 상세"
      className={cn(
        "flex flex-col rounded-3xl bg-background-1",
        embedded ? "border border-border-3" : "max-h-[85dvh] overflow-hidden",
      )}
    >
      <div className="flex items-center justify-between gap-4 border-b border-border-3 px-6 py-4">
        <h3 className="truncate text-lg font-bold text-text-1">
          {getAssetDisplayName(asset)}
        </h3>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-text-3 transition-colors hover:bg-background-2 hover:text-text-1"
          aria-label="에셋 상세 닫기"
        >
          <Icon icon={closeCircleLinear} width="22" />
        </button>
      </div>

      <div
        className={cn(
          "min-h-0 px-4 py-5 sm:px-6",
          !embedded && "overflow-y-auto",
        )}
      >
        <div className="relative mb-4 overflow-hidden rounded-lg bg-background-3">
          <button
            type="button"
            onClick={() => prevAsset && onSelectAsset(prevAsset.id)}
            disabled={!prevAsset}
            className={cn(
              "absolute left-3 top-1/2 z-10 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-background-1/90 text-text-2 backdrop-blur transition-colors",
              prevAsset
                ? "cursor-pointer hover:bg-background-1 hover:text-text-1"
                : "cursor-not-allowed opacity-40",
            )}
            aria-label="이전 에셋"
          >
            ←
          </button>

          <a
            href={asset.url}
            target="_blank"
            rel="noreferrer"
            className="block"
          >
            <AssetPreview asset={asset} />
          </a>

          <button
            type="button"
            onClick={() => nextAsset && onSelectAsset(nextAsset.id)}
            disabled={!nextAsset}
            className={cn(
              "absolute right-3 top-1/2 z-10 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-background-1/90 text-text-2 backdrop-blur transition-colors",
              nextAsset
                ? "cursor-pointer hover:bg-background-1 hover:text-text-1"
                : "cursor-not-allowed opacity-40",
            )}
            aria-label="다음 에셋"
          >
            →
          </button>
        </div>

        <dl className="mb-4 grid grid-cols-2 gap-x-6 gap-y-3">
          <InfoRow label="별명" value={asset.displayName ?? "-"} />
          <InfoRow label="카테고리" value={asset.category.name} />
          <InfoRow label="파일명" value={getAssetFilename(asset.url)} />
          <InfoRow label="형식" value={asset.mimeType} />
          <InfoRow label="크기" value={formatAssetFileSize(asset.sizeBytes)} />
          <InfoRow
            label="해상도"
            value={formatAssetResolution(asset.width, asset.height)}
          />
          <InfoRow
            label="업로드 일시"
            value={formatAssetDate(asset.createdAt)}
          />
        </dl>

        <div className="space-y-4">
          <CodeInfoBlock
            label="URL"
            value={asset.url}
            copied={copiedType === "url"}
            icon={<Icon icon={linkMinimalistic2Linear} width="14" />}
            onCopy={() => onCopy(asset, "url")}
          />
          <CodeInfoBlock
            label="마크다운"
            value={buildAssetMarkdown(asset)}
            copied={copiedType === "markdown"}
            icon={<Icon icon={codeSquareLinear} width="14" />}
            onCopy={() => onCopy(asset, "markdown")}
          />
        </div>

        <div
          className={cn(
            "mt-4 grid gap-3",
            !embedded && "md:grid-cols-[minmax(0,1fr)_12rem]",
          )}
        >
          <label className="grid gap-1.5">
            <span className="text-[12px] text-text-3">별명</span>
            <input
              type="text"
              value={displayNameDraft}
              maxLength={200}
              onChange={(event) => setDisplayNameDraft(event.target.value)}
              disabled={isSavingMetadata}
              className="h-10 rounded-xl border border-border-3 bg-background-1 px-3 text-sm text-text-2 outline-none transition-colors placeholder:text-text-4 focus:border-primary-1 disabled:cursor-not-allowed disabled:opacity-60"
              placeholder={getAssetFilename(asset.url)}
            />
          </label>
          <label className="grid gap-1.5">
            <div>
              <span className="text-[12px] text-text-3 mr-1">카테고리</span>
              <span
                className={cn(
                  "rounded-full border px-2 py-1 text-[11px] font-semibold",
                  getAssetCategoryTone(asset.category),
                )}
              >
                {asset.category.name}
              </span>
            </div>
            <DropSelect
              value={
                selectedCategoryId === null ? "" : String(selectedCategoryId)
              }
              onChange={(value) =>
                setCategoryIdDraft(value ? Number(value) : null)
              }
              disabled={isSavingMetadata}
              ariaLabel="카테고리"
              className="w-full"
              triggerClassName="h-10 rounded-xl text-sm text-text-2"
              placeholder="카테고리 선택"
              options={categories.map((category) => ({
                label: category.name,
                value: String(category.id),
              }))}
            />
          </label>
        </div>

        <div className="mt-6 flex justify-end gap-3">
          <button
            type="button"
            onClick={() => {
              if (selectedCategoryId === null) {
                return;
              }

              onUpdateMetadata(asset, {
                displayName: displayNameDraft.trim() || null,
                categoryId: selectedCategoryId,
              });
            }}
            disabled={
              isSavingMetadata ||
              !isMetadataChanged ||
              selectedCategoryId === null
            }
            className="inline-flex h-9 items-center justify-center rounded-xl bg-primary-1 px-4 text-sm font-semibold text-white transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSavingMetadata ? "저장 중" : "저장"}
          </button>
          <button
            type="button"
            onClick={() => onRequestDelete(asset)}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-negative-1 px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90"
          >
            <Icon icon={trashBinMinimalisticLinear} width="16" />
            삭제
          </button>
        </div>
      </div>
    </section>
  );

  return embedded ? (
    detail
  ) : (
    <Modal
      isOpen
      onClose={onClose}
      withBackground
      aria-label="에셋 상세 보기"
      className="w-[min(94vw,42rem)] p-0 text-left"
    >
      {detail}
    </Modal>
  );
}

function CodeInfoBlock({
  label,
  value,
  copied,
  icon,
  onCopy,
}: {
  label: string;
  value: string;
  copied: boolean;
  icon: ReactNode;
  onCopy: () => void;
}) {
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <p className="text-xs font-normal leading-none text-text-3">{label}</p>
        <button
          type="button"
          onClick={onCopy}
          aria-label={`${label} ${copied ? "복사됨" : "복사"}`}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-border-3 px-3 py-1.5 text-[13px] font-normal leading-none text-text-2 transition-colors hover:bg-background-2 hover:text-text-1"
        >
          {icon}
          {copied ? "복사됨" : "복사"}
        </button>
      </div>
      <pre className="overflow-x-auto rounded-lg bg-background-2 px-4 py-3 text-[13px] font-normal leading-5 text-text-1">
        <code>{value}</code>
      </pre>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="mb-1.5 text-xs font-normal leading-none text-text-3">
        {label}
      </dt>
      <dd className="pl-2 text-sm font-normal leading-5 text-text-1">
        {value}
      </dd>
    </div>
  );
}

function AssetPreview({ asset }: { asset: Asset }) {
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);
  }, [asset.url]);

  if (hasError) {
    return (
      <div className="flex min-h-72 items-center justify-center px-6 py-10 text-sm text-text-4">
        이미지를 불러오지 못했습니다.
      </div>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element -- arbitrary admin asset hosts are allowed
    <img
      src={asset.url}
      alt={getAssetDisplayName(asset)}
      className="w-full object-contain"
      style={{ maxHeight: "60vh" }}
      onError={() => setHasError(true)}
    />
  );
}
