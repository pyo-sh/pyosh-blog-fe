"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@iconify/react/offline";
import clipboardLinear from "@iconify-icons/solar/clipboard-linear";
import galleryWideLinear from "@iconify-icons/solar/gallery-wide-linear";
import linkMinimalistic2Linear from "@iconify-icons/solar/link-minimalistic-2-linear";
import { toast } from "sonner";
import type { PendingImage } from "../lib/image-handler";
import type { Asset } from "@entities/asset";
import { AssetPickerModal } from "@entities/asset";
import { normalizeAssetUrl, toCanonicalAssetUrl } from "@shared/lib/asset-url";
import { cn } from "@shared/lib/style-utils";

interface ThumbnailUploaderProps {
  value: string;
  onChange: (value: string) => void;
  onFile: (file: File) => void;
  attachment?: PendingImage;
  onCancelUpload: () => void;
  onRetry: () => void;
  sessionAssets?: Asset[];
}

const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/svg+xml",
]);
const MAX_FILE_SIZE = 10 * 1024 * 1024;

function isValidImage(file: File): boolean {
  return ALLOWED_IMAGE_TYPES.has(file.type) && file.size <= MAX_FILE_SIZE;
}

export function ThumbnailUploader({
  value,
  onChange,
  onFile,
  attachment,
  onCancelUpload,
  onRetry,
  sessionAssets,
}: ThumbnailUploaderProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isAwaitingPaste, setIsAwaitingPaste] = useState(false);
  const pendingFile = attachment?.file;
  const previewUrl = attachment?.blobUrl;
  const [urlDraft, setUrlDraft] = useState(value);
  const [showUrlInput, setShowUrlInput] = useState(false);
  const isUploading =
    Boolean(attachment) &&
    ["pending", "uploading", "waiting"].includes(attachment?.status ?? "");
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  useEffect(() => {
    setUrlDraft(value);
  }, [value]);

  useEffect(() => {
    if (!isAwaitingPaste) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsAwaitingPaste(false);
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsAwaitingPaste(false);
      }
    };
    const handlePaste = (event: ClipboardEvent) => {
      const imageFile = Array.from(event.clipboardData?.files ?? []).find(
        (file) => file.type.startsWith("image/"),
      );

      if (!imageFile) {
        toast.error("이미지를 복사해 주세요.");

        return;
      }

      if (!isValidImage(imageFile)) {
        toast.error(
          "JPEG, PNG, GIF, WebP, SVG 형식의 10MB 이하 이미지만 가능합니다.",
        );

        return;
      }

      event.preventDefault();
      onFile(imageFile);
      setIsAwaitingPaste(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("paste", handlePaste);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("paste", handlePaste);
    };
  }, [isAwaitingPaste, onFile]);

  function uploadFile(file: File) {
    if (!isValidImage(file)) {
      toast.error(
        "JPEG, PNG, GIF, WebP, SVG 형식의 10MB 이하 이미지만 가능합니다.",
      );

      return;
    }
    onFile(file);
  }

  return (
    <div className="space-y-2.5" ref={containerRef}>
      <div className="flex gap-2 overflow-x-auto">
        <button
          type="button"
          onClick={() => {
            setIsAwaitingPaste(false);
            setIsPickerOpen(true);
          }}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap leading-none rounded-xl border border-border-3 px-3 text-[11px] font-medium text-text-2 transition-colors hover:border-border-2 hover:text-text-1 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Icon icon={galleryWideLinear} width="14" aria-hidden="true" />
          에셋 갤러리
        </button>
        <button
          type="button"
          onClick={() => setShowUrlInput((current) => !current)}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap leading-none rounded-xl border border-border-3 px-3 text-[11px] font-medium text-text-2 transition-colors hover:border-border-2 hover:text-text-1"
        >
          <Icon icon={linkMinimalistic2Linear} width="14" aria-hidden="true" />
          URL
        </button>
        <button
          type="button"
          onClick={() => setIsAwaitingPaste((current) => !current)}
          className={cn(
            "inline-flex h-9 items-center gap-1.5 whitespace-nowrap leading-none rounded-xl border px-3 text-[11px] font-medium transition-colors",
            isAwaitingPaste
              ? "border-primary-1 bg-primary-1/10 text-primary-1"
              : "border-border-3 text-text-2 hover:border-border-2 hover:text-text-1",
          )}
        >
          <Icon icon={clipboardLinear} width="14" aria-hidden="true" />
          {isAwaitingPaste ? "붙여넣기 대기 중..." : "클립보드"}
        </button>
        <button
          type="button"
          onClick={() => {
            onChange("");
          }}
          className="inline-flex h-9 shrink-0 items-center whitespace-nowrap leading-none rounded-xl border border-negative-1/20 px-3 text-[11px] font-medium text-negative-1 transition-colors hover:bg-negative-1/10"
        >
          삭제
        </button>
      </div>

      {showUrlInput ? (
        <div className="space-y-2">
          <input
            type="text"
            inputMode="url"
            value={urlDraft}
            onChange={(event) => {
              const nextValue = event.target.value;

              setUrlDraft(nextValue);
              onChange(nextValue);
            }}
            placeholder="https://example.com/thumbnail.jpg"
            aria-label="썸네일 URL"
            className="h-10 flex-1 rounded-xl border border-border-3 bg-background-1 px-3 text-[13px] text-text-2 outline-none transition-colors placeholder:text-text-4 focus:border-primary-1"
          />
          <p className="text-[11px] text-text-4">
            URL 입력은 실시간으로 반영됩니다.
          </p>
        </div>
      ) : null}

      <div
        className={cn(
          "flex min-h-52 flex-col items-center justify-center rounded-2xl border border-dashed bg-background-1 p-4 text-center transition-colors",
          isDragging ? "border-primary-1 bg-primary-1/5" : "border-border-3",
        )}
        onDragOver={(event) => {
          event.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setIsDragging(false);
          const file = event.dataTransfer.files[0];
          if (file) {
            void uploadFile(file);
          }
        }}
      >
        {previewUrl || value ? (
          // eslint-disable-next-line @next/next/no-img-element -- arbitrary remote hosts are allowed for admin preview
          <img
            src={previewUrl || normalizeAssetUrl(value)}
            alt="썸네일 미리보기"
            className="max-h-44 rounded-[0.85rem] object-cover shadow-[0px_18px_40px_0px_rgba(0,0,0,0.08)]"
          />
        ) : (
          <div className="space-y-2">
            <p className="text-[13px] font-medium text-text-2">
              드래그 앤 드롭 또는 버튼으로 썸네일을 선택하세요.
            </p>
            <p className="text-[11px] text-text-4">
              JPEG, PNG, GIF, WebP, SVG · 최대 10MB
            </p>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="h-9 rounded-xl border border-border-3 px-3 text-[11px] font-medium text-text-2 transition-colors hover:border-border-2 hover:text-text-1"
          >
            {attachment?.requiresReselection ? "새 파일 선택" : "파일 선택"}
          </button>
          {pendingFile && !attachment?.requiresReselection ? (
            <button
              type="button"
              onClick={onRetry}
              disabled={isUploading}
              className="inline-flex h-9 items-center gap-2 rounded-xl bg-primary-1 px-3 text-[11px] font-semibold text-white transition-opacity disabled:opacity-60"
            >
              {isUploading ? `전송 중 ${attachment?.progress ?? 0}%` : "재시도"}
            </button>
          ) : null}
          {pendingFile || isAwaitingPaste ? (
            <button
              type="button"
              onClick={() => {
                onCancelUpload();
                setIsAwaitingPaste(false);
              }}
              className="rounded-[0.8rem] border border-border-3 px-3 py-2 text-xs font-medium text-text-2 transition-colors hover:border-border-2 hover:text-text-1"
            >
              취소
            </button>
          ) : null}
        </div>
      </div>

      {attachment?.requiresReselection ? (
        <p role="status" className="text-xs text-negative-1">
          이 첨부는 다시 전송할 수 없습니다. 새 파일 선택으로 다시 첨부하세요.
        </p>
      ) : null}

      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/gif,image/webp,image/svg+xml"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) {
            void uploadFile(file);
          }
          event.target.value = "";
        }}
      />

      <AssetPickerModal
        isOpen={isPickerOpen}
        onClose={() => setIsPickerOpen(false)}
        sessionAssets={sessionAssets}
        onSelect={(url) => {
          onChange(toCanonicalAssetUrl(url));
          setIsAwaitingPaste(false);
          setIsPickerOpen(false);
          toast.success("에셋 갤러리에서 썸네일을 선택했습니다.");
        }}
      />
    </div>
  );
}
