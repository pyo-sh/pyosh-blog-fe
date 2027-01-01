"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AssetBulkActionBar } from "./asset-bulk-action-bar";
import { AssetCategoryManagerModal } from "./asset-category-manager-modal";
import { AssetDetailModal } from "./asset-detail-modal";
import { AssetGrid } from "./asset-grid";
import { AssetGridSkeleton } from "./asset-grid-skeleton";
import { AssetPagination } from "./asset-pagination";
import { AssetToolbar } from "./asset-toolbar";
import { DeleteAssetsModal } from "./delete-assets-modal";
import { type PendingUploadFile, UploadZone } from "./upload-zone";
import type { EditorAssetGalleryProps } from "./editor-asset-gallery";
import {
  adminAssetKeys,
  buildAssetMarkdown,
  createAssetCategory,
  deleteAsset,
  deleteAssetCategory,
  deleteAssets,
  fetchAssetCategories,
  fetchAssets,
  findAssetCategoryByKey,
  getInitialAssetDisplayName,
  updateAsset,
  updateAssetCategory,
  updateAssetsCategory,
  uploadAssets,
  type Asset,
  type AssetCategory,
} from "@entities/asset";
import { toCanonicalAssetUrl } from "@shared/lib/asset-url";
import { getErrorMessage } from "@shared/lib/get-error-message";
import { cn } from "@shared/lib/style-utils";
import { Modal } from "@shared/ui/libs";

const PAGE_SIZE = 18;
const GALLERY_INLINE_DETAIL_MEDIA_QUERY = "(min-width: 67.5rem)";
const MAX_FILES = 5;
const MAX_FILE_SIZE = 10 * 1024 * 1024;
const ACCEPTED_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/svg+xml",
]);
const EMPTY_ASSETS: Asset[] = [];

export function AssetUploader({
  editor,
}: {
  editor?: EditorAssetGalleryProps;
}) {
  const uploadPanelId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const previewUrls = useRef(new Set<string>());
  const galleryTrigger = useRef<HTMLElement | null>(null);
  const detailTrigger = useRef<HTMLElement | null>(null);
  const galleryHeading = useRef<HTMLHeadingElement>(null);
  const detailPanel = useRef<HTMLDivElement>(null);
  const enabled = editor?.isOpen ?? true;
  const embedded = Boolean(editor);
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [categoryFilterId, setCategoryFilterId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [defaultUploadCategoryId, setDefaultUploadCategoryId] = useState<
    number | null
  >(null);
  const [bulkCategoryId, setBulkCategoryId] = useState<number | null>(null);
  const [isCategoryManagerOpen, setIsCategoryManagerOpen] = useState(false);
  const [categoryToDelete, setCategoryToDelete] =
    useState<AssetCategory | null>(null);
  const [pendingCategoryId, setPendingCategoryId] = useState<number | null>(
    null,
  );
  const [isUploadPanelOpen, setIsUploadPanelOpen] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<PendingUploadFile[]>([]);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [lastSelectedIndex, setLastSelectedIndex] = useState<number | null>(
    null,
  );
  const [deleteTargetIds, setDeleteTargetIds] = useState<number[]>([]);
  const [detailDeleteIndex, setDetailDeleteIndex] = useState<number | null>(
    null,
  );
  const [detailAssetId, setDetailAssetId] = useState<number | null>(null);
  const [copiedState, setCopiedState] = useState<{
    id: number;
    type: "url" | "markdown";
  } | null>(null);
  const trimmedSearch = search.trim();
  const activePanel =
    deleteTargetIds.length > 0
      ? "delete"
      : categoryToDelete
        ? "delete-category"
        : isCategoryManagerOpen
          ? "categories"
          : null;

  useEffect(() => {
    if (!enabled || !embedded) return;
    if (activePanel) {
      panelRef.current?.focus();
    } else if (galleryTrigger.current) {
      const trigger = galleryTrigger.current;
      if (trigger.isConnected) trigger.focus();
      else galleryHeading.current?.focus();
      galleryTrigger.current = null;
    }
  }, [activePanel, embedded, enabled]);

  useEffect(() => {
    const urls = previewUrls.current;

    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  const categoriesQuery = useQuery({
    queryKey: adminAssetKeys.categories(),
    queryFn: fetchAssetCategories,
    enabled,
  });

  const assetsQuery = useQuery({
    queryKey: adminAssetKeys.list({
      page,
      limit: PAGE_SIZE,
      categoryId: categoryFilterId,
      q: trimmedSearch,
    }),
    enabled,
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[3].categoryId === categoryFilterId &&
      previousQuery?.queryKey[3].q === (trimmedSearch || undefined)
        ? previousData
        : undefined,
    queryFn: () =>
      fetchAssets({
        page,
        limit: PAGE_SIZE,
        categoryId: categoryFilterId,
        q: trimmedSearch || undefined,
      }),
  });

  const uploadMutation = useMutation({
    mutationFn: (files: PendingUploadFile[]) => {
      setUploadProgress(0);

      return uploadAssets(
        files.map((item) => item.file),
        setUploadProgress,
        files.map((item) => ({
          displayName: item.displayName.trim() || null,
          categoryId: item.categoryId ?? undefined,
        })),
      );
    },
    onSuccess: async () => {
      toast.success(
        "업로드가 완료되었습니다. 최신 에셋을 맨 위에서 확인하세요.",
      );
      setUploadProgress(null);
      setPage(1);
      clearPendingFiles();
      await queryClient.invalidateQueries({ queryKey: adminAssetKeys.all() });
    },
    onError: (error) => {
      setUploadProgress(null);
      toast.error(getErrorMessage(error, "에셋 업로드에 실패했습니다."));
    },
  });

  const assets = assetsQuery.isPlaceholderData
    ? EMPTY_ASSETS
    : (assetsQuery.data?.data ?? EMPTY_ASSETS);
  const meta = assetsQuery.data?.meta;
  const categories = categoriesQuery.data ?? [];
  const fallbackDefaultCategory =
    findAssetCategoryByKey(categories, "default") ?? categories[0] ?? null;
  const selectedUploadCategoryId =
    defaultUploadCategoryId ?? fallbackDefaultCategory?.id ?? null;
  const shouldShowUploadPanel =
    isUploadPanelOpen ||
    (!embedded && (pendingFiles.length > 0 || uploadMutation.isPending));
  const isUploadPanelPinned =
    !embedded && (pendingFiles.length > 0 || uploadMutation.isPending);

  const uploadZone = (
    <UploadZone
      files={pendingFiles}
      isUploading={uploadMutation.isPending}
      uploadProgress={uploadProgress}
      errorMessage={
        uploadMutation.isError
          ? getErrorMessage(uploadMutation.error, "에셋 업로드에 실패했습니다.")
          : null
      }
      categories={categories}
      defaultCategoryId={selectedUploadCategoryId}
      isDefaultCategoryDisabled={
        categoriesQuery.isPending || uploadMutation.isPending
      }
      onFilesAdded={addFiles}
      onDefaultCategoryChange={setDefaultUploadCategoryId}
      onOpenCategoryManager={() => {
        rememberGalleryTrigger();
        setIsCategoryManagerOpen(true);
      }}
      onUpdateFileMetadata={updatePendingFileMetadata}
      onRemoveFile={removePendingFile}
      onClear={clearPendingFiles}
      onUpload={() => {
        if (pendingFiles.length === 0) {
          toast.error("업로드할 파일을 먼저 선택하세요.");

          return;
        }

        uploadMutation.mutate(pendingFiles);
      }}
    />
  );

  const deleteMutation = useMutation({
    mutationFn: async (ids: number[]) => {
      if (ids.length === 1) {
        await deleteAsset(ids[0]);
      } else {
        await deleteAssets(ids);
      }

      return ids;
    },
    onSuccess: async (deletedIds) => {
      const deletedSet = new Set(deletedIds);

      if (deletedIds.length === 1) {
        toast.success("에셋을 삭제했습니다.");
      } else {
        toast.success(`${deletedIds.length}개의 에셋을 삭제했습니다.`);
      }

      if (
        detailDeleteIndex !== null &&
        detailAssetId !== null &&
        deletedSet.has(detailAssetId)
      ) {
        const remainingAssets = assets.filter(
          (asset) => !deletedSet.has(asset.id),
        );
        const nextAsset =
          remainingAssets[detailDeleteIndex] ??
          remainingAssets[detailDeleteIndex - 1] ??
          null;
        setDetailAssetId(nextAsset?.id ?? null);
      }

      setSelectedIds((current) => current.filter((id) => !deletedSet.has(id)));
      setLastSelectedIndex(null);
      const listQueries = { queryKey: adminAssetKeys.lists() };
      await queryClient.cancelQueries(listQueries);
      queryClient.removeQueries({ ...listQueries, type: "inactive" });
      queryClient.setQueriesData<Awaited<ReturnType<typeof fetchAssets>>>(
        { ...listQueries, type: "active" },
        (result) => {
          if (!result?.data.some(({ id }) => deletedSet.has(id))) return result;

          return {
            ...result,
            data: result.data.filter(({ id }) => !deletedSet.has(id)),
          };
        },
      );
      await queryClient.invalidateQueries({ queryKey: adminAssetKeys.all() });
      setDeleteTargetIds([]);
      setDetailDeleteIndex(null);
    },
    onError: (error) => {
      toast.error(getErrorMessage(error, "에셋 삭제에 실패했습니다."));
    },
  });

  const updateAssetMutation = useMutation({
    mutationFn: ({
      assetId,
      displayName,
      categoryId,
    }: {
      assetId: number;
      displayName: string | null;
      categoryId: number;
    }) => updateAsset(assetId, { displayName, categoryId }),
    onSuccess: async () => {
      toast.success("에셋 정보를 저장했습니다.");
      await queryClient.invalidateQueries({ queryKey: adminAssetKeys.all() });
    },
    onError: (error) => {
      toast.error(getErrorMessage(error, "에셋 정보 저장에 실패했습니다."));
    },
  });

  const bulkCategoryMutation = useMutation({
    mutationFn: ({ ids, categoryId }: { ids: number[]; categoryId: number }) =>
      updateAssetsCategory(ids, categoryId),
    onSuccess: async (_, variables) => {
      toast.success(
        `${variables.ids.length}개의 에셋 카테고리를 변경했습니다.`,
      );
      setSelectedIds([]);
      setLastSelectedIndex(null);
      setBulkCategoryId(null);
      await queryClient.invalidateQueries({ queryKey: adminAssetKeys.all() });
    },
    onError: (error) => {
      toast.error(getErrorMessage(error, "카테고리 일괄 변경에 실패했습니다."));
    },
  });

  const createCategoryMutation = useMutation({
    mutationFn: createAssetCategory,
    onSuccess: async () => {
      toast.success("에셋 카테고리를 추가했습니다.");
      await queryClient.invalidateQueries({
        queryKey: adminAssetKeys.categories(),
      });
    },
    onError: (error) => {
      toast.error(getErrorMessage(error, "카테고리 추가에 실패했습니다."));
    },
  });

  const updateCategoryMutation = useMutation({
    mutationFn: ({ id, name }: { id: number; name: string }) =>
      updateAssetCategory(id, { name }),
    onMutate: (variables) => {
      setPendingCategoryId(variables.id);
    },
    onSuccess: async () => {
      toast.success("에셋 카테고리를 저장했습니다.");
      await queryClient.invalidateQueries({ queryKey: adminAssetKeys.all() });
    },
    onError: (error) => {
      toast.error(getErrorMessage(error, "카테고리 저장에 실패했습니다."));
    },
    onSettled: () => {
      setPendingCategoryId(null);
    },
  });

  const deleteCategoryMutation = useMutation({
    mutationFn: deleteAssetCategory,
    onMutate: (id) => {
      setPendingCategoryId(id);
    },
    onSuccess: async (_, id) => {
      toast.success(
        "에셋 카테고리를 삭제했습니다. 연결된 에셋은 미분류로 이동했습니다.",
      );
      if (categoryFilterId === id) setCategoryFilter(null);
      if (defaultUploadCategoryId === id) setDefaultUploadCategoryId(null);
      const uncategorizedId = findAssetCategoryByKey(
        categories,
        "uncategorized",
      )?.id;
      setPendingFiles((current) =>
        current.map((file) =>
          file.categoryId === id
            ? { ...file, categoryId: uncategorizedId ?? null }
            : file,
        ),
      );
      await queryClient.invalidateQueries({ queryKey: adminAssetKeys.all() });
      setCategoryToDelete(null);
    },
    onError: (error) => {
      toast.error(getErrorMessage(error, "카테고리 삭제에 실패했습니다."));
    },
    onSettled: () => {
      setPendingCategoryId(null);
    },
  });

  useEffect(() => {
    if (meta && meta.totalPages > 0 && page > meta.totalPages) {
      setPage(meta.totalPages);
    }
  }, [meta, page]);

  useEffect(() => {
    if (defaultUploadCategoryId !== null) {
      return;
    }

    const defaultCategory = findAssetCategoryByKey(categories, "default");
    if (defaultCategory) {
      setDefaultUploadCategoryId(defaultCategory.id);
    }
  }, [categories, defaultUploadCategoryId]);

  useEffect(() => {
    if (
      bulkCategoryId !== null &&
      !categories.some((category) => category.id === bulkCategoryId)
    ) {
      setBulkCategoryId(null);
    }
  }, [bulkCategoryId, categories]);

  useEffect(() => {
    setSelectedIds((current) => {
      const next = current.filter((id) =>
        assets.some((asset) => asset.id === id),
      );

      return next.length === current.length &&
        next.every((id, index) => id === current[index])
        ? current
        : next;
    });
  }, [assets]);

  useEffect(() => {
    if (detailAssetId && !assets.some((asset) => asset.id === detailAssetId)) {
      setDetailAssetId(null);
    }
  }, [assets, detailAssetId]);

  useEffect(() => {
    if (!selectionMode || embedded || activePanel) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        exitSelectionMode();
      }
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [activePanel, embedded, selectionMode]);

  useEffect(() => {
    if (!copiedState) {
      return;
    }

    const timeout = window.setTimeout(() => {
      setCopiedState(null);
    }, 1800);

    return () => window.clearTimeout(timeout);
  }, [copiedState]);

  function clearPendingFiles() {
    previewUrls.current.forEach((url) => URL.revokeObjectURL(url));
    previewUrls.current.clear();
    setPendingFiles([]);
  }

  function addFiles(inputFiles: FileList | File[]) {
    const incoming = Array.from(inputFiles);

    if (incoming.length === 0) {
      return;
    }

    const next = [...pendingFiles];

    for (const file of incoming) {
      if (next.length >= MAX_FILES) {
        toast.error(
          `최대 ${MAX_FILES}개까지 업로드 대기열에 담을 수 있습니다.`,
        );
        break;
      }

      if (!ACCEPTED_TYPES.has(file.type)) {
        toast.error(`지원하지 않는 파일 형식입니다: ${file.name}`);
        continue;
      }

      if (file.size > MAX_FILE_SIZE) {
        toast.error(
          `10MB를 초과하는 파일은 업로드할 수 없습니다: ${file.name}`,
        );
        continue;
      }

      const duplicate = next.some(
        (item) =>
          item.file.name === file.name &&
          item.file.size === file.size &&
          item.file.lastModified === file.lastModified,
      );

      if (duplicate) {
        continue;
      }

      const previewUrl =
        file.type === "image/svg+xml" ? undefined : URL.createObjectURL(file);
      if (previewUrl) previewUrls.current.add(previewUrl);
      next.push({
        id: `${file.name}-${file.lastModified}-${file.size}`,
        file,
        displayName: getInitialAssetDisplayName(file.name),
        categoryId: selectedUploadCategoryId,
        previewUrl,
      });
    }

    setPendingFiles(next);
  }

  function updatePendingFileMetadata(
    id: string,
    metadata: { displayName?: string; categoryId?: number | null },
  ) {
    setPendingFiles((current) =>
      current.map((item) =>
        item.id === id
          ? {
              ...item,
              displayName: metadata.displayName ?? item.displayName,
              categoryId:
                metadata.categoryId !== undefined
                  ? metadata.categoryId
                  : item.categoryId,
            }
          : item,
      ),
    );
  }

  function removePendingFile(id: string) {
    const url = pendingFiles.find((item) => item.id === id)?.previewUrl;
    if (url) {
      URL.revokeObjectURL(url);
      previewUrls.current.delete(url);
    }
    setPendingFiles((current) => current.filter((item) => item.id !== id));
  }

  function enterSelectionMode() {
    setDetailAssetId(null);
    setSelectionMode(true);
  }

  function exitSelectionMode() {
    setSelectionMode(false);
    setSelectedIds([]);
    setLastSelectedIndex(null);
  }

  function toggleSelect(
    id: number,
    index: number,
    options: { shiftKey: boolean } = { shiftKey: false },
  ) {
    setSelectedIds((current) => {
      if (
        options.shiftKey &&
        lastSelectedIndex !== null &&
        assets[lastSelectedIndex]
      ) {
        const start = Math.min(lastSelectedIndex, index);
        const end = Math.max(lastSelectedIndex, index);
        const rangeIds = assets.slice(start, end + 1).map((asset) => asset.id);
        const next = new Set(current);

        rangeIds.forEach((rangeId) => next.add(rangeId));

        return Array.from(next);
      }

      return current.includes(id)
        ? current.filter((value) => value !== id)
        : [...current, id];
    });

    setLastSelectedIndex(index);
  }

  function selectAll(checked: boolean) {
    setSelectedIds(checked ? assets.map((asset) => asset.id) : []);
    setLastSelectedIndex(
      checked && assets.length > 0 ? assets.length - 1 : null,
    );
  }

  async function handleCopy(asset: Asset, type: "url" | "markdown") {
    const text =
      type === "url"
        ? toCanonicalAssetUrl(asset.url)
        : buildAssetMarkdown(asset);

    try {
      await navigator.clipboard.writeText(text);
      setCopiedState({ id: asset.id, type });
      toast.info(
        type === "url" ? "URL을 복사했습니다." : "마크다운을 복사했습니다.",
      );
    } catch {
      toast.error("클립보드 복사에 실패했습니다.");
    }
  }

  function requestDelete(ids: number[]) {
    if (ids.length === 0) {
      return;
    }

    rememberGalleryTrigger();
    setDeleteTargetIds(ids);
  }

  function requestDeleteFromDetail(asset: Asset) {
    setDetailDeleteIndex(assets.findIndex((item) => item.id === asset.id));
    requestDelete([asset.id]);
  }

  function rememberGalleryTrigger() {
    if (embedded && document.activeElement instanceof HTMLElement) {
      galleryTrigger.current = document.activeElement;
    }
  }

  function handlePageChange(nextPage: number) {
    setPage(nextPage);
    setSelectedIds([]);
    setLastSelectedIndex(null);
    setSelectionMode(false);
  }

  function setGallerySearch(value: string) {
    setSearch(value);
    if (value.trim() !== trimmedSearch) handlePageChange(1);
  }

  function setCategoryFilter(id: number | null) {
    setCategoryFilterId(id);
    if (id !== categoryFilterId) handlePageChange(1);
  }

  function handleRenameCategory(category: AssetCategory, name: string) {
    const trimmed = name.trim();
    if (!trimmed || trimmed === category.name) {
      return;
    }

    updateCategoryMutation.mutate({ id: category.id, name: trimmed });
  }

  function closeCategoryManager() {
    if (deleteCategoryMutation.isPending) return;
    if (categoryToDelete) {
      setCategoryToDelete(null);
    } else {
      setIsCategoryManagerOpen(false);
    }
  }

  function cancelDelete() {
    if (deleteMutation.isPending) return;
    setDeleteTargetIds([]);
    setDetailDeleteIndex(null);
  }

  function closeEditorGallery() {
    exitSelectionMode();
    setBulkCategoryId(null);
    editor?.onClose();
  }

  function handleEditorClose() {
    if (activePanel === "delete") {
      cancelDelete();
    } else if (activePanel) {
      closeCategoryManager();
    } else if (selectionMode) {
      exitSelectionMode();
      galleryHeading.current?.focus();
    } else {
      closeEditorGallery();
    }
  }

  function openDetail(id: number) {
    if (embedded && document.activeElement instanceof HTMLElement) {
      detailTrigger.current = document.activeElement;
    }
    setDetailAssetId(id);
    if (!embedded) return;

    const isStacked = !window.matchMedia(GALLERY_INLINE_DETAIL_MEDIA_QUERY)
      .matches;
    if (detailAssetId !== null && !isStacked) return;

    requestAnimationFrame(() => {
      const panel = detailPanel.current;
      panel?.focus({ preventScroll: isStacked });
      if (isStacked)
        panel?.scrollIntoView({ block: "start", inline: "nearest" });
    });
  }

  function closeDetail() {
    setDetailAssetId(null);
    if (embedded) {
      (detailTrigger.current?.isConnected
        ? detailTrigger.current
        : galleryHeading.current
      )?.focus();
      detailTrigger.current = null;
    }
  }

  const detailAsset = assets.find((asset) => asset.id === detailAssetId);
  const isLoading = assetsQuery.isPending || assetsQuery.isPlaceholderData;

  const toolbar = (
    <AssetToolbar
      search={search}
      categoryFilterId={categoryFilterId}
      categories={categories}
      isUploadPanelOpen={shouldShowUploadPanel}
      uploadPanelId={uploadPanelId}
      uploadQueueCount={pendingFiles.length}
      isUploadPanelPinned={isUploadPanelPinned}
      onToggleUploadPanel={() => setIsUploadPanelOpen((current) => !current)}
      onSearchChange={setGallerySearch}
      onCategoryFilterChange={setCategoryFilter}
      onResetFilters={() => {
        setGallerySearch("");
        setCategoryFilter(null);
      }}
    />
  );

  const uploadPanel = (
    <div id={uploadPanelId} hidden={!shouldShowUploadPanel}>
      {shouldShowUploadPanel ? uploadZone : null}
    </div>
  );

  const grid = isLoading ? (
    <AssetGridSkeleton />
  ) : assetsQuery.isError ? (
    <section className="rounded-[1.75rem] border border-negative-1/20 bg-negative-1/10 px-6 py-10 text-center">
      <p className="text-sm text-negative-1" role="alert">
        {getErrorMessage(assetsQuery.error, "에셋 목록을 불러오지 못했습니다.")}
      </p>
      <button
        type="button"
        onClick={() => void assetsQuery.refetch()}
        className="mt-4 rounded-xl border border-negative-1/20 px-4 py-2 text-sm font-medium text-negative-1 hover:bg-negative-1/10"
      >
        다시 시도
      </button>
    </section>
  ) : (
    <AssetGrid
      assets={assets}
      totalCount={meta?.total ?? assets.length}
      hasFilters={Boolean(trimmedSearch || categoryFilterId !== null)}
      detailAssetId={embedded ? detailAssetId : null}
      selectionMode={selectionMode}
      selectedIds={selectedIds}
      deletingIds={
        deleteMutation.isPending ? (deleteMutation.variables ?? []) : []
      }
      copiedAssetId={copiedState?.type === "url" ? copiedState.id : null}
      isPending={deleteMutation.isPending}
      onEnterSelectionMode={enterSelectionMode}
      onToggleSelect={toggleSelect}
      onCopyUrl={(asset) => void handleCopy(asset, "url")}
      onOpenDetail={openDetail}
    />
  );

  const bulkActions = selectionMode ? (
    <AssetBulkActionBar
      embedded={embedded}
      selectedCount={selectedIds.length}
      categories={categories}
      bulkCategoryId={bulkCategoryId}
      isApplyingCategory={bulkCategoryMutation.isPending}
      isDeleting={deleteMutation.isPending}
      isPageFullySelected={
        assets.length > 0 &&
        assets.every((asset) => selectedIds.includes(asset.id))
      }
      onBulkCategoryChange={setBulkCategoryId}
      onApplyCategory={() => {
        if (bulkCategoryId === null) return;
        bulkCategoryMutation.mutate({
          ids: selectedIds,
          categoryId: bulkCategoryId,
        });
      }}
      onToggleSelectAll={() =>
        selectAll(!assets.every((asset) => selectedIds.includes(asset.id)))
      }
      onRequestDelete={() => requestDelete(selectedIds)}
      onDone={exitSelectionMode}
    />
  ) : null;

  const pagination =
    meta && meta.totalPages > 0 ? (
      <AssetPagination
        page={page}
        totalPages={meta.totalPages}
        isFetching={assetsQuery.isFetching}
        onPageChange={handlePageChange}
      />
    ) : null;

  const detail = (
    <AssetDetailModal
      embedded={embedded}
      assets={assets}
      categories={categories}
      assetId={deleteTargetIds.length > 0 && !embedded ? null : detailAssetId}
      copiedType={copiedState?.id === detailAssetId ? copiedState.type : null}
      isSavingMetadata={updateAssetMutation.isPending}
      onClose={closeDetail}
      onCopy={(asset, type) => void handleCopy(asset, type)}
      onUpdateMetadata={(asset, metadata) =>
        updateAssetMutation.mutate({
          assetId: asset.id,
          displayName: metadata.displayName,
          categoryId: metadata.categoryId,
        })
      }
      onRequestDelete={requestDeleteFromDetail}
      onSelectAsset={setDetailAssetId}
    />
  );

  const deleteDialog = (
    <DeleteAssetsModal
      embedded={embedded}
      ids={deleteTargetIds}
      isDeleting={deleteMutation.isPending}
      onCancel={cancelDelete}
      onConfirm={() => deleteMutation.mutate(deleteTargetIds)}
    />
  );

  const categoryManager = (
    <AssetCategoryManagerModal
      embedded={embedded}
      isOpen={isCategoryManagerOpen}
      categoryToDelete={categoryToDelete}
      categories={categories}
      pendingCategoryId={pendingCategoryId}
      isMutating={
        createCategoryMutation.isPending ||
        updateCategoryMutation.isPending ||
        deleteCategoryMutation.isPending
      }
      onClose={closeCategoryManager}
      onCreate={(name) => createCategoryMutation.mutate(name)}
      onRename={handleRenameCategory}
      onRequestDelete={(category) => {
        if (!category.isProtected) setCategoryToDelete(category);
      }}
      onConfirmDelete={() => {
        if (categoryToDelete)
          deleteCategoryMutation.mutate(categoryToDelete.id);
      }}
    />
  );

  if (!editor) {
    return (
      <div className="space-y-6">
        {toolbar}
        {uploadPanel}
        {grid}
        {bulkActions}
        {pagination}
        {deleteDialog}
        {detail}
        {categoryManager}
      </div>
    );
  }

  return (
    <Modal
      isOpen={editor.isOpen}
      onClose={handleEditorClose}
      onRestoreFocus={editor.onRestoreFocus}
      withBackground
      aria-label={
        activePanel === "delete"
          ? deleteTargetIds.length === 1
            ? "에셋 삭제 확인"
            : "에셋 일괄 삭제 확인"
          : activePanel === "delete-category"
            ? "에셋 카테고리 삭제 확인"
            : activePanel === "categories"
              ? "에셋 카테고리 관리"
              : "이미지 삽입"
      }
      className={cn(
        "max-h-[94dvh] min-w-0 overflow-hidden rounded-2xl bg-background-1 text-left",
        activePanel
          ? "w-[min(94vw,38rem)]"
          : "h-[min(94dvh,56rem)] w-[min(96vw,78rem)]",
      )}
    >
      <div
        className={cn(
          "h-full min-h-0 flex-col overflow-y-auto overscroll-contain",
          activePanel ? "hidden" : "flex",
        )}
      >
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border-3 px-4 py-3 sm:px-6">
          <h2
            ref={galleryHeading}
            tabIndex={-1}
            className="text-lg font-semibold"
          >
            이미지 삽입
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <label className="cursor-pointer rounded-xl border border-border-3 px-3 py-2 text-sm font-medium focus-within:ring-2 focus-within:ring-primary-1">
              기기에서 본문에 추가
              <input
                type="file"
                accept={Array.from(ACCEPTED_TYPES).join(",")}
                multiple
                className="sr-only"
                disabled={selectionMode}
                onChange={(event) => {
                  const files = event.currentTarget.files;
                  if (files?.length) editor.onSelectLocalFiles(files);
                  event.currentTarget.value = "";
                }}
              />
            </label>
            <button
              type="button"
              onClick={closeEditorGallery}
              className="rounded-xl px-3 py-2 text-sm text-text-2 hover:bg-background-2"
            >
              닫기
            </button>
          </div>
        </header>
        <div className="relative z-10 shrink-0 px-4 pt-4 sm:px-6">
          {toolbar}
        </div>
        <div className="isolate flex min-h-40 flex-1 flex-col gap-4 overflow-auto px-4 py-4 sm:px-6 [@media(max-height:560px)]:flex-none [@media(max-height:560px)]:overflow-visible">
          {uploadPanel}
          <div
            className={cn(
              "grid min-w-0 shrink-0 gap-4",
              detailAsset && "lg:grid-cols-[minmax(0,1fr)_minmax(19rem,27rem)]",
            )}
          >
            <div className="min-w-0" aria-busy={isLoading}>
              {grid}
            </div>
            {detailAsset ? (
              <div ref={detailPanel} tabIndex={-1} className="min-w-0">
                {detail}
              </div>
            ) : null}
          </div>
        </div>
        <footer className="relative z-10 shrink-0 border-t border-border-3 px-4 py-3 sm:px-6">
          {bulkActions}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 max-w-full">{pagination}</div>
            <button
              type="button"
              disabled={
                selectionMode || !detailAsset || updateAssetMutation.isPending
              }
              onClick={() => {
                if (detailAsset) editor.onInsertAsset(detailAsset);
              }}
              className="ml-auto rounded-xl bg-primary-1 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              본문에 삽입
            </button>
          </div>
        </footer>
      </div>
      {activePanel ? (
        <div
          ref={panelRef}
          tabIndex={-1}
          className="max-h-[90dvh] overflow-y-auto overscroll-contain"
        >
          {activePanel === "delete" ? deleteDialog : categoryManager}
        </div>
      ) : null}
    </Modal>
  );
}
