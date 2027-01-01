"use client";

import type { ComponentType, FormEvent, ReactNode } from "react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Icon } from "@iconify/react/offline";
import archiveLinear from "@iconify-icons/solar/archive-linear";
import checkCircleLinear from "@iconify-icons/solar/check-circle-linear";
import disketteLinear from "@iconify-icons/solar/diskette-linear";
import eyeLinear from "@iconify-icons/solar/eye-linear";
import galleryWideLinear from "@iconify-icons/solar/gallery-wide-linear";
import uploadLinear from "@iconify-icons/solar/upload-linear";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { MarkdownEditor } from "./markdown-editor";
import { MarkdownPreview } from "./markdown-preview";
import { PostCardPreview } from "./post-card-preview";
import { PreviewModal } from "./preview-modal";
import { PublishConfirmModal } from "./publish-confirm-modal";
import { TagChipInput } from "./tag-chip-input";
import { ThumbnailUploader } from "./thumbnail-uploader";
import {
  attachmentRanges,
  legacyAttachmentComments,
} from "../lib/attachment-ranges";
import {
  imageDestinations,
  imageUploadTargets,
} from "../lib/image-destinations";
import {
  AttachmentQueue,
  getPendingImageIds,
  validatePendingImageFile,
} from "../lib/image-handler";
import { insertMarkdownImage } from "../lib/markdown-commands";
import { PostEditSession, thumbnailField } from "../lib/post-edit-session";
import {
  mapPostToFormValues,
  type PostFormValues,
} from "../lib/post-form-values";
import type { EditorView } from "@codemirror/view";
import type { InvalidAssetReference } from "@shared/api/types";
import {
  adminAssetKeys,
  fetchAssetCategories,
  findAssetCategoryByKey,
  AssetPickerModal,
} from "@entities/asset";
import { type Asset } from "@entities/asset";
import {
  adminCategoryKeys,
  fetchCategoriesAdmin,
  publicCategoryKeys,
  type Category,
} from "@entities/category";
import {
  adminPostKeys,
  createPost,
  updatePost,
  type CreatePostBody,
  type PostDetail,
} from "@entities/post";
import { ApiResponseError } from "@shared/api";
import { normalizeAssetUrl, toCanonicalAssetUrl } from "@shared/lib/asset-url";
import { getErrorMessage } from "@shared/lib/get-error-message";
import { cn } from "@shared/lib/style-utils";
import { DropSelect, Spinner, type DropSelectOption } from "@shared/ui/libs";

type EditorTab = "all" | "info" | "editor-split" | "editor-only";
type SubmitIntent =
  | "save"
  | "publish"
  | "archive"
  | "restore-draft"
  | "unpublish";

interface ImageGalleryProps {
  isOpen: boolean;
  onClose: () => void;
  onRestoreFocus?: () => void;
  onInsertAsset: (asset: Asset) => void;
  onSelectLocalFiles: (files: FileList | File[]) => void;
}

interface PostFormProps {
  ImageGallery?: ComponentType<ImageGalleryProps>;
  mode?: "create" | "edit";
  postId?: number;
  initialValues?: Partial<PostFormValues>;
  cancelLabel?: string;
  onCancel?: () => void;
  onSuccess?: (post: PostDetail) => void;
}

const DEFAULT_VALUES: PostFormValues = {
  title: "",
  categoryId: null,
  tags: [],
  status: "draft",
  visibility: "public",
  searchIndexable: true,
  commentStatus: "open",
  thumbnailUrl: "",
  summary: "",
  description: "",
  contentMd: "",
};

type PostMetadata = Omit<PostFormValues, "contentMd" | "thumbnailUrl">;
type AttachmentRow = { id: string; kind: "body" | "thumbnail" | "legacy" };

function postMetadata({
  contentMd: _contentMd,
  thumbnailUrl: _thumbnailUrl,
  ...fields
}: PostFormValues): PostMetadata {
  return fields;
}

const COMMENT_STATUS_OPTIONS: Array<{
  label: string;
  value: "open" | "locked" | "disabled";
}> = [
  { label: "열림", value: "open" },
  { label: "잠김", value: "locked" },
  { label: "비활성", value: "disabled" },
];

const TABS: Array<{ id: EditorTab; label: string }> = [
  { id: "all", label: "전체" },
  { id: "info", label: "정보" },
  { id: "editor-split", label: "에디터 + 프리뷰" },
  { id: "editor-only", label: "에디터" },
];

const EDITOR_INLINE_PREVIEW_MEDIA_QUERY = "(min-width: 67.5rem)";
const PAGE_TAB_CLASS =
  "inline-flex h-8 items-center justify-center rounded-md px-3.5 border-none bg-transparent text-[13px] font-medium leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-1/20";
const SECONDARY_BUTTON_CLASS =
  "inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border-3 bg-transparent px-4 text-sm font-medium text-text-2 transition-[background-color,transform] hover:bg-background-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-1/20 disabled:opacity-60";
const PRIMARY_BUTTON_CLASS =
  "inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-primary-1 px-4 text-sm font-medium text-white transition-[opacity,transform] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-1/20 disabled:opacity-60";

function createInitialValues(
  initialValues?: Partial<PostFormValues>,
): PostFormValues {
  return {
    ...DEFAULT_VALUES,
    ...initialValues,
    tags: initialValues?.tags ?? DEFAULT_VALUES.tags,
  };
}

function buildPayload(values: PostFormValues): CreatePostBody {
  const normalizeOptionalText = (value: string) => {
    const trimmed = value.trim();

    return trimmed ? trimmed : null;
  };

  return {
    title: values.title.trim(),
    categoryId: values.categoryId ?? 0,
    contentMd: values.contentMd,
    thumbnailUrl: toCanonicalAssetUrl(values.thumbnailUrl.trim()) || null,
    status: values.status,
    visibility: values.visibility,
    searchIndexable: values.searchIndexable,
    commentStatus: values.commentStatus,
    tags: values.tags.length > 0 ? values.tags : undefined,
    summary: normalizeOptionalText(values.summary),
    description: normalizeOptionalText(values.description),
  };
}

function extractMarkdownImageUrls(contentMd: string): string[] {
  return [
    ...new Set(
      imageDestinations(contentMd)
        .map(({ url }) => toCanonicalAssetUrl(url))
        .filter((url) => url && !/^pending-upload:/i.test(url)),
    ),
  ];
}

function sortCategories(categories: Category[]): Category[] {
  return [...categories]
    .sort((left, right) => left.sortOrder - right.sortOrder)
    .map((category) => ({
      ...category,
      children: sortCategories(category.children ?? []),
    }));
}

function flattenCategoryOptions(
  categories: Category[],
  depth = 0,
): Array<DropSelectOption<number>> {
  return categories.flatMap((category) => {
    const prefix = depth === 0 ? "" : `\u3000`.repeat(depth);

    return [
      {
        label: `${prefix}${category.name}`,
        triggerLabel: category.name,
        value: category.id,
      },
      ...flattenCategoryOptions(category.children ?? [], depth + 1),
    ];
  });
}

function getCommentStatusDescription(
  commentStatus: PostFormValues["commentStatus"],
) {
  if (commentStatus === "locked") {
    return "기존 댓글만 표시";
  }

  if (commentStatus === "disabled") {
    return "댓글 영역 숨김";
  }

  return "댓글 작성 가능";
}

function CompactMetaLabel({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <span className="shrink-0 text-[11px] font-medium text-text-4">
        {label}
      </span>
      {children}
    </div>
  );
}

function VisibilityToggle({
  isPublic,
  onToggle,
}: {
  isPublic: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={cn(
        "relative h-6 w-11 rounded-full transition-colors",
        isPublic ? "bg-primary-1" : "bg-border-3",
      )}
      aria-label="공개 전환"
    >
      <span
        className={cn(
          "absolute left-[2px] top-[2px] h-5 w-5 rounded-full bg-white transition-transform",
          isPublic ? "translate-x-5" : "translate-x-0",
        )}
      />
    </button>
  );
}

function SearchIndexableToggle({
  checked,
  disabled,
  onToggle,
}: {
  checked: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label="검색엔진 노출"
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        "relative h-6 w-11 rounded-full transition-colors",
        checked ? "bg-primary-1" : "bg-border-3",
        "disabled:cursor-not-allowed disabled:opacity-50",
      )}
    >
      <span
        className={cn(
          "absolute left-[2px] top-[2px] h-5 w-5 rounded-full bg-white transition-transform",
          checked ? "translate-x-5" : "translate-x-0",
        )}
      />
    </button>
  );
}

function MetaFormRow({
  label,
  labelSuffix,
  children,
  hint,
}: {
  label: string;
  labelSuffix?: ReactNode;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <div className="mb-5 flex flex-col gap-1.5 last:mb-0">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div className="whitespace-nowrap text-[12px] font-semibold text-text-2">
          {label}
        </div>
        {labelSuffix ? (
          <div className="whitespace-nowrap text-right text-[11px] text-text-4">
            {labelSuffix}
          </div>
        ) : null}
      </div>
      <div className="min-w-0">
        {children}
        {hint ? <p className="mt-1.5 text-[11px] text-text-4">{hint}</p> : null}
      </div>
    </div>
  );
}

export function PostForm(props: PostFormProps) {
  return (
    <PostFormSession
      key={`${props.mode ?? "create"}:${props.postId ?? "new"}`}
      {...props}
    />
  );
}

function PostFormSession({
  mode = "create",
  postId,
  initialValues,
  ImageGallery,
  cancelLabel,
  onCancel,
  onSuccess,
}: PostFormProps) {
  const queryClient = useQueryClient();
  const nextInitialValues = useMemo(
    () => createInitialValues(initialValues),
    [initialValues],
  );
  const nextInitialSignature = useMemo(
    () => JSON.stringify(nextInitialValues),
    [nextInitialValues],
  );
  const initialStatusRef = useRef(nextInitialValues.status);
  const hydrationSignature = useRef(nextInitialSignature);
  const [metadata, setMetadata] = useState(() =>
    postMetadata(nextInitialValues),
  );
  const metadataRef = useRef(metadata);
  const metadataSignature = useMemo(() => JSON.stringify(metadata), [metadata]);
  const cleanMetadataSignature = useRef(metadataSignature);
  const [activeTab, setActiveTab] = useState<EditorTab>("all");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pendingIntent, setPendingIntent] = useState<SubmitIntent | null>(null);
  const [showPublishConfirm, setShowPublishConfirm] = useState(false);
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [showImageGallery, setShowImageGallery] = useState(false);
  const [showThumbnailPicker, setShowThumbnailPicker] = useState(false);
  const [isDesktopPreview, setIsDesktopPreview] = useState(false);
  const [editorView, setEditorView] = useState<EditorView | null>(null);
  const [queue] = useState(
    () =>
      new AttachmentQueue(undefined, async (kind) => {
        const categories = await queryClient.ensureQueryData({
          queryKey: adminAssetKeys.categories(),
          queryFn: fetchAssetCategories,
        });
        const category = findAssetCategoryByKey(
          categories,
          kind === "thumbnail" ? "thumbnail" : "default",
        );
        if (!category)
          throw new Error(
            "첨부 기본 분류를 불러오지 못했습니다. 다시 시도하세요.",
          );

        return category.id;
      }),
  );
  const pendingImages = useSyncExternalStore(
    queue.subscribe,
    queue.getSnapshot,
    queue.getSnapshot,
  );
  const [session] = useState(
    () => new PostEditSession(nextInitialValues, queue),
  );
  const editorState = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  const thumbnail = editorState.field(thumbnailField);
  const ranges = editorState.field(attachmentRanges);
  const previewContent = editorState.doc.toString();
  const values = {
    ...metadata,
    contentMd: previewContent,
    thumbnailUrl: thumbnail.url,
  };
  const isDirty =
    metadataSignature !== cleanMetadataSignature.current ||
    session.isDirty(editorState);
  const mountedRef = useRef(true);
  const [invalidReferences, setInvalidReferences] = useState<
    InvalidAssetReference[]
  >([]);
  const fileReselectRef = useRef<HTMLInputElement | null>(null);
  const reselectTargetRef = useRef<AttachmentRow | null>(null);
  const recoveryReferenceRef = useRef<InvalidAssetReference | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    session.start();

    return () => {
      mountedRef.current = false;
      session.stop();
    };
  }, [session]);

  useEffect(() => {
    if (
      isDirty ||
      editorState.readOnly ||
      hydrationSignature.current === nextInitialSignature
    )
      return;
    hydrationSignature.current = nextInitialSignature;
    initialStatusRef.current = nextInitialValues.status;
    metadataRef.current = postMetadata(nextInitialValues);
    cleanMetadataSignature.current = JSON.stringify(metadataRef.current);
    setMetadata(metadataRef.current);
    session.reset(nextInitialValues);
  }, [
    editorState.readOnly,
    isDirty,
    nextInitialSignature,
    nextInitialValues,
    session,
  ]);

  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const mediaQuery = window.matchMedia(EDITOR_INLINE_PREVIEW_MEDIA_QUERY);
    const updateViewport = () => {
      setIsDesktopPreview(mediaQuery.matches);
    };

    updateViewport();
    mediaQuery.addEventListener("change", updateViewport);

    return () => {
      mediaQuery.removeEventListener("change", updateViewport);
    };
  }, []);

  const assetCategoriesQuery = useQuery({
    queryKey: adminAssetKeys.categories(),
    queryFn: fetchAssetCategories,
  });
  const categoriesQuery = useQuery({
    queryKey: adminCategoryKeys.tree(),
    queryFn: () => fetchCategoriesAdmin(),
  });

  const invalidateSavedPost = (id: number) =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: adminAssetKeys.all() }),
      queryClient.invalidateQueries({ queryKey: adminPostKeys.all() }),
      queryClient.invalidateQueries({ queryKey: adminPostKeys.detail(id) }),
      queryClient.invalidateQueries({ queryKey: adminCategoryKeys.all() }),
      queryClient.invalidateQueries({ queryKey: publicCategoryKeys.all() }),
    ]);

  const mutation = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: async (nextValues: PostFormValues) => {
      if (!navigator.onLine) {
        throw new Error("오프라인 상태입니다. 연결 후 다시 저장해 주세요.");
      }

      const payload = buildPayload(nextValues);
      const signal = AbortSignal.timeout(30_000);

      try {
        if (mode === "edit") {
          if (postId === undefined) {
            throw new Error("수정할 글 ID가 없습니다.");
          }

          return await updatePost(postId, payload, signal);
        }

        return await createPost(payload, signal);
      } catch (error) {
        if (signal.aborted || error instanceof TypeError) {
          throw new Error(
            "저장 결과를 확인할 수 없습니다. 다시 저장하기 전에 게시글 목록을 확인해 주세요.",
            { cause: error },
          );
        }

        throw error;
      }
    },
    onSuccess: (post) => {
      void invalidateSavedPost(post.id);
      if (!mountedRef.current) return;

      const persistedValues = mapPostToFormValues(post);
      metadataRef.current = postMetadata(persistedValues);
      cleanMetadataSignature.current = JSON.stringify(metadataRef.current);
      setMetadata(metadataRef.current);
      session.acceptSaved(persistedValues);
      setInvalidReferences([]);
      initialStatusRef.current = persistedValues.status;
      setPendingIntent(null);
      setShowPublishConfirm(false);
      hydrationSignature.current = nextInitialSignature;
      onSuccess?.(post);
    },
    onSettled: () => {
      session.endSave();
    },
    onError: (error) => {
      if (!mountedRef.current) return;
      setShowPublishConfirm(false);
      if (error instanceof ApiResponseError && error.invalidReferences) {
        setInvalidReferences(error.invalidReferences);
        setAttachmentDisplaySource(session.getSnapshot().doc.toString());
      }
      setPendingIntent(null);
      toast.error(getErrorMessage(error, "글 저장에 실패했습니다."));
    },
  });

  const categories = categoriesQuery.data
    ? sortCategories(categoriesQuery.data)
    : [];
  const selectedCategoryName = useMemo(() => {
    const stack = [...categories];

    while (stack.length > 0) {
      const category = stack.shift();
      if (!category) {
        continue;
      }
      if (category.id === values.categoryId) {
        return category.name;
      }
      stack.unshift(...(category.children ?? []));
    }

    return "";
  }, [categories, values.categoryId]);
  const categoryOptions = useMemo(
    () => flattenCategoryOptions(categories),
    [categories],
  );
  const commentStatusOptions = useMemo(
    () =>
      COMMENT_STATUS_OPTIONS.map((option) => ({
        label: option.label,
        value: option.value,
      })),
    [],
  );
  const isCategoryUnavailable =
    categoriesQuery.isPending ||
    (!categoriesQuery.isError && categories.length === 0);
  const [attachmentDisplaySource, setAttachmentDisplaySource] =
    useState(previewContent);
  useEffect(() => {
    const timer = window.setTimeout(
      () => setAttachmentDisplaySource(previewContent),
      150,
    );

    return () => window.clearTimeout(timer);
  }, [previewContent]);

  const shouldScanAssetUrls = pendingImages.size > 0 || showThumbnailPicker;
  const currentPostAssetUrls = useMemo(
    () =>
      shouldScanAssetUrls
        ? extractMarkdownImageUrls(attachmentDisplaySource)
        : [],
    [attachmentDisplaySource, shouldScanAssetUrls],
  );
  const scannedLegacyIds = useMemo(
    () => [
      ...new Set([
        ...getPendingImageIds(attachmentDisplaySource),
        ...legacyAttachmentComments(attachmentDisplaySource).map(
          ({ id }) => id,
        ),
      ]),
    ],
    [attachmentDisplaySource],
  );
  const legacyIds = useMemo(
    () =>
      attachmentDisplaySource === previewContent
        ? scannedLegacyIds.filter((id) => session.legacyTargets(id).length > 0)
        : scannedLegacyIds,
    [
      attachmentDisplaySource,
      previewContent,
      scannedLegacyIds,
      ranges,
      session,
    ],
  );
  const actionableReferences = useMemo(
    () =>
      invalidReferences.filter((reference) => {
        if (reference.field === "thumbnailUrl") {
          return (
            thumbnail.uploadId === null &&
            toCanonicalAssetUrl(reference.url) ===
              toCanonicalAssetUrl(thumbnail.url)
          );
        }

        return attachmentDisplaySource === previewContent
          ? session.imageTargets(reference.url).length > 0
          : imageUploadTargets(attachmentDisplaySource, reference.url).length >
              0;
      }),
    [
      attachmentDisplaySource,
      invalidReferences,
      previewContent,
      ranges,
      session,
      thumbnail.url,
      thumbnail.uploadId,
    ],
  );
  const ownedIds = new Set(ranges.map(({ uploadId }) => uploadId));
  const visibleBodyUploads = new Set([
    ...ownedIds,
    ...[...pendingImages.values()]
      .filter(
        ({ kind, uploadedUrl }) =>
          kind === "body" &&
          uploadedUrl &&
          currentPostAssetUrls.includes(uploadedUrl),
      )
      .map(({ id }) => id),
  ]);
  const rows: AttachmentRow[] = [
    ...[...visibleBodyUploads].map(
      (id): AttachmentRow => ({ id, kind: "body" }),
    ),
    ...legacyIds.map((id): AttachmentRow => ({ id, kind: "legacy" })),
  ];
  if (thumbnail.uploadId)
    rows.push({ id: thumbnail.uploadId, kind: "thumbnail" });
  const currentPostAssets = [...pendingImages.values()].flatMap((image) =>
    image.asset &&
    (visibleBodyUploads.has(image.id) || image.uploadedUrl === thumbnail.url)
      ? [{ ...image.asset, createdAt: new Date().toISOString() }]
      : [],
  );
  const pendingImageCount = ownedIds.size + legacyIds.length;

  function clearThumbnailErrors() {
    setInvalidReferences((current) =>
      current.filter(({ field }) => field !== "thumbnailUrl"),
    );
  }

  function handleFieldChange<Key extends keyof PostMetadata | "thumbnailUrl">(
    key: Key,
    value: PostFormValues[Key],
  ) {
    if (session.getSnapshot().readOnly) return;
    if (key === "thumbnailUrl" && typeof value === "string") {
      session.setThumbnail(value);
      clearThumbnailErrors();

      return;
    }
    const next = { ...metadataRef.current, [key]: value };
    metadataRef.current = next;
    setMetadata(next);
  }

  function addUpload(file: File, kind: "body" | "thumbnail" = "body") {
    const error = validatePendingImageFile(file);
    if (error) {
      toast.error(error);

      return;
    }

    return queue.add(file, kind, {
      displayName: file.name.replace(/\.[^./\\]+$/, ""),
      categoryId: findAssetCategoryByKey(
        assetCategoriesQuery.data ?? [],
        kind === "thumbnail" ? "thumbnail" : "default",
      )?.id,
    });
  }

  function attachThumbnail(file: File) {
    if (session.getSnapshot().readOnly) return;
    const image = addUpload(file, "thumbnail");
    if (!image) return;
    session.attachThumbnail(image);
  }

  function insertPendingFiles(files: FileList | File[]) {
    if (session.getSnapshot().readOnly) return;
    const images = Array.from(files).flatMap((file) => {
      const image = addUpload(file);

      return image ? [image] : [];
    });
    if (!images.length) return;
    session.insert(images);
    setShowImageGallery(false);
  }

  function reselectAttachment(file: File, { kind, id }: AttachmentRow) {
    const latest = session.getSnapshot();
    if (latest.readOnly) return;
    if (kind === "thumbnail") {
      if (latest.field(thumbnailField).uploadId === id) attachThumbnail(file);

      return;
    }
    const { targets, replaced } = session.reselectTargets(
      id,
      kind === "legacy",
    );
    if (!targets.length) return;
    const image = addUpload(file);
    if (image)
      session.track(
        targets.map((target) => ({ target, image })),
        replaced,
      );
  }

  function repairReference(reference: InvalidAssetReference, file?: File) {
    const latest = session.getSnapshot();
    if (latest.readOnly) return;
    if (reference.field === "thumbnailUrl") {
      const { url, uploadId } = latest.field(thumbnailField);
      if (
        uploadId !== null ||
        toCanonicalAssetUrl(url.trim()) !== toCanonicalAssetUrl(reference.url)
      )
        return;
      if (file) attachThumbnail(file);
      else handleFieldChange("thumbnailUrl", "");

      return;
    }
    const targets = session.imageTargets(reference.url);
    if (!targets.length) return;
    if (file) {
      const image = addUpload(file);
      if (!image) return;
      session.track(targets.map((target) => ({ target, image })));
    } else session.removeTargets(targets);
  }

  function insertExistingAsset(asset: Asset) {
    if (!editorView || session.getSnapshot().readOnly) return;
    const canonicalUrl = toCanonicalAssetUrl(asset.url);
    const alt =
      canonicalUrl
        .split("/")
        .pop()
        ?.replace(/\.[^./\\]+$/, "") || "이미지";
    insertMarkdownImage(editorView, alt, canonicalUrl);
    setShowImageGallery(false);
  }

  function rejectSubmission(message: string) {
    setSubmitError(message);
    setShowPublishConfirm(false);
  }

  function submitWithIntent(intent: SubmitIntent) {
    if (session.getSnapshot().readOnly) return;
    const latest = metadataRef.current;
    const nextStatus =
      intent === "publish"
        ? "published"
        : intent === "archive"
          ? "archived"
          : intent === "restore-draft" || intent === "unpublish"
            ? "draft"
            : latest.status === "published" &&
                initialStatusRef.current !== "published"
              ? "draft"
              : latest.status;

    if (latest.categoryId === null) {
      rejectSubmission("카테고리를 선택하세요.");

      return;
    }

    if (!latest.title.trim()) {
      rejectSubmission("제목을 입력하세요.");

      return;
    }

    if (latest.title.trim().length > 200) {
      rejectSubmission("제목은 200자 이하로 입력하세요.");

      return;
    }

    if (latest.summary.length > 200) {
      rejectSubmission("summary는 200자 이하로 입력하세요.");

      return;
    }

    if (latest.description.length > 300) {
      rejectSubmission("description은 300자 이하로 입력하세요.");

      return;
    }

    const snapshot = session.beginSave();
    if (snapshot.status === "pending") {
      setAttachmentDisplaySource(session.getSnapshot().doc.toString());
      rejectSubmission(
        "첨부가 완료되지 않았습니다. 이미지 전송을 기다리거나 재시도·파일 재선택·제거 후 저장하세요.",
      );

      return;
    }
    if (snapshot.status === "legacy-thumbnail") {
      rejectSubmission(
        "썸네일에 미완료 첨부 주소가 남아 있습니다. 정보 탭에서 파일을 다시 선택하거나 URL을 교체·삭제한 뒤 저장하세요.",
      );
      setActiveTab("info");

      return;
    }
    if (snapshot.status !== "ready") return;
    setSubmitError(null);
    setPendingIntent(intent);
    setInvalidReferences([]);
    mutation.mutate({ ...latest, ...snapshot.content, status: nextStatus });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submitWithIntent("save");
  }

  const secondaryAction =
    values.status === "archived"
      ? { label: "초안으로 복원", intent: "restore-draft" as const }
      : values.status === "published"
        ? { label: "발행 취소", intent: "unpublish" as const }
        : { label: "보관", intent: "archive" as const };

  const shouldRenderEditor =
    activeTab === "all" ||
    activeTab === "editor-split" ||
    activeTab === "editor-only";
  const shouldRenderInlinePreview =
    shouldRenderEditor && activeTab !== "editor-only" && isDesktopPreview;
  const shouldRenderTitleField = activeTab === "all" || activeTab === "info";
  const isPrivate = values.visibility === "private";
  const searchIndexLabel = isPrivate
    ? "비공개 글은 검색 제외"
    : values.searchIndexable
      ? "검색 노출"
      : "검색 차단";

  return (
    <>
      <form
        onSubmit={handleSubmit}
        className="flex h-full min-h-0 flex-col overflow-hidden bg-background-1"
      >
        <fieldset disabled={editorState.readOnly} className="contents">
          <div className="border-b border-border-4 bg-background-2 px-3 py-2">
            <div className="flex flex-wrap items-center gap-1">
              {TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    PAGE_TAB_CLASS,
                    activeTab === tab.id
                      ? "bg-primary-1 text-white hover:bg-primary-1"
                      : "text-text-3 hover:bg-background-3 hover:text-text-1",
                  )}
                >
                  {tab.label}
                </button>
              ))}
              {isDirty ? (
                <span className="ml-auto rounded-full border border-warning-1/20 bg-warning-2 px-3 py-1 text-xs font-medium text-warning-1">
                  저장되지 않은 변경
                </span>
              ) : null}
            </div>
          </div>

          {shouldRenderTitleField ? (
            <div className="flex items-center border-b border-border-4 px-6 pb-3 pt-4">
              <input
                id="title"
                name="title"
                type="text"
                maxLength={200}
                value={values.title}
                onChange={(event) =>
                  handleFieldChange("title", event.target.value)
                }
                placeholder="제목을 입력하세요"
                aria-label="제목"
                className="h-16 w-full border-b-2 border-transparent bg-transparent px-0 py-3 text-[1.8rem] font-semibold tracking-[-0.03em] text-text-1 outline-none transition-colors placeholder:text-text-4 focus:border-primary-1 md:text-[2rem]"
              />
            </div>
          ) : null}

          <div
            className="max-h-40 overflow-y-auto px-6 py-2 text-xs"
            aria-label="첨부 전송 상태"
          >
            <p className="text-text-4">
              첨부 전송과 글 저장은 별개입니다. 새로고침·탭 닫기·화면 이동 시
              미저장 내용과 로컬 파일은 복구되지 않습니다.
            </p>
            {rows.map((row) => {
              const { id, kind } = row;
              const unownedMarker = kind === "legacy";
              const image = unownedMarker ? undefined : pendingImages.get(id);
              const blocked = ranges.find(
                (range) => range.uploadId === id && range.blocked,
              );

              return (
                <div
                  key={`${kind}:${id}`}
                  className="flex flex-wrap items-center gap-2 py-1"
                  data-attachment-id={id}
                >
                  <span>
                    {image?.alt ?? id} ·{" "}
                    {unownedMarker
                      ? "확인할 수 없는 첨부 · 파일 다시 선택 필요"
                      : image
                        ? {
                            pending: "전송 준비",
                            uploading: "전송 중",
                            waiting: "확인 대기",
                            uploaded: "전송 완료 · 글 저장은 별도",
                            error: "전송 실패",
                            canceled: "취소됨",
                          }[image.status]
                        : "원본 유실 · 다시 선택 필요"}
                  </span>
                  {image && (
                    <progress
                      aria-label={`${image.alt} 전송률`}
                      value={image.progress}
                      max={100}
                    />
                  )}
                  {image?.uploadedUrl &&
                    !blocked &&
                    ownedIds.has(id) &&
                    image.kind === "body" && (
                      <button type="button" onClick={() => session.resume(id)}>
                        본문에 반영
                      </button>
                    )}
                  {blocked && (
                    <>
                      <span role="status">
                        이 위치에서는 이미지를 표시할 수 없습니다.
                        {blocked.kind === "insert"
                          ? " 에디터에서 커서를 이미지가 표시되는 위치로 옮기거나 첨부를 제거하세요."
                          : " 이미지 참조를 복구하거나 첨부를 제거하세요."}
                      </span>
                      {blocked.kind === "insert" && (
                        <button
                          type="button"
                          disabled={activeTab === "info"}
                          onClick={() => {
                            if (!session.moveToCursor(id))
                              toast.error(
                                "이미지를 표시할 수 있는 위치에 커서를 두세요.",
                              );
                          }}
                        >
                          커서 위치에 삽입
                        </button>
                      )}
                    </>
                  )}
                  {image?.errorMessage && (
                    <span role="status">{image.errorMessage}</span>
                  )}
                  {image?.file &&
                    !image.requiresReselection &&
                    ["error", "canceled"].includes(image.status) && (
                      <button type="button" onClick={() => queue.retry(id)}>
                        재시도
                      </button>
                    )}
                  {image &&
                    ["pending", "uploading", "waiting"].includes(
                      image.status,
                    ) && (
                      <button type="button" onClick={() => queue.cancel(id)}>
                        전송 취소
                      </button>
                    )}
                  {(unownedMarker ||
                    !image ||
                    image.requiresReselection ||
                    image.status === "error" ||
                    image.status === "canceled") && (
                    <button
                      type="button"
                      onClick={() => {
                        recoveryReferenceRef.current = null;
                        reselectTargetRef.current = row;
                        fileReselectRef.current?.click();
                      }}
                    >
                      파일 다시 선택
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      kind === "thumbnail"
                        ? session.discardThumbnailUpload(id)
                        : session.removeAttachment(id, kind === "legacy")
                    }
                  >
                    첨부 제거
                  </button>
                </div>
              );
            })}
            <input
              ref={fileReselectRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file && recoveryReferenceRef.current)
                  repairReference(recoveryReferenceRef.current, file);
                else if (file && reselectTargetRef.current !== null)
                  reselectAttachment(file, reselectTargetRef.current);
                event.target.value = "";
              }}
            />
            {actionableReferences.map((reference, index) => (
              <p role="alert" key={index}>
                {reference.field === "thumbnailUrl" ? "썸네일" : "본문 이미지"}:{" "}
                {reference.url} ({reference.reason}) —{" "}
                {reference.placeholderId
                  ? `첨부 ${reference.placeholderId}: `
                  : ""}
                파일을 새로 첨부해 이 주소를 교체하거나 제거하세요.
                <button
                  type="button"
                  onClick={() => {
                    recoveryReferenceRef.current = reference;
                    reselectTargetRef.current = null;
                    fileReselectRef.current?.click();
                  }}
                >
                  이 이미지 다시 선택
                </button>
                <button
                  type="button"
                  onClick={() => repairReference(reference)}
                >
                  이 참조 제거
                </button>
              </p>
            ))}
          </div>

          {submitError ? (
            <div className="mx-5 mt-5 rounded-2xl border border-negative-1/20 bg-negative-1/5 px-4 py-3 text-sm text-negative-1 md:mx-6">
              {submitError}
            </div>
          ) : null}

          {categoriesQuery.isError ? (
            <div className="mx-5 mt-5 rounded-2xl border border-negative-1/20 bg-negative-1/5 px-4 py-3 text-sm text-negative-1 md:mx-6">
              {getErrorMessage(
                categoriesQuery.error,
                "카테고리 목록을 불러오지 못했습니다.",
              )}
            </div>
          ) : null}

          {!categoriesQuery.isPending && categories.length === 0 ? (
            <div className="mx-5 mt-5 rounded-2xl border border-warning-1/20 bg-warning-2 px-4 py-3 text-sm text-warning-1 md:mx-6">
              카테고리를 먼저 생성하세요.
            </div>
          ) : null}

          <div
            className={cn(
              "min-h-0 flex-1",
              activeTab === "all"
                ? "overflow-y-auto"
                : "flex flex-col overflow-hidden",
            )}
          >
            {activeTab === "all" ? (
              <section className="border-b border-border-4 px-6 py-3">
                <div className="flex flex-wrap items-center gap-4">
                  <CompactMetaLabel label="카테고리">
                    <div className="min-w-40">
                      <DropSelect
                        value={values.categoryId}
                        options={categoryOptions}
                        disabled={categoriesQuery.isPending}
                        ariaLabel="카테고리"
                        placeholder={
                          categoriesQuery.isPending
                            ? "카테고리 불러오는 중..."
                            : "카테고리 선택"
                        }
                        className="w-full"
                        triggerClassName="rounded-lg text-[13px] text-text-2 focus-visible:border-primary-1"
                        optionClassName="text-[13px] text-text-2"
                        onChange={(value) =>
                          handleFieldChange("categoryId", value)
                        }
                      />
                    </div>
                  </CompactMetaLabel>

                  <CompactMetaLabel label="태그">
                    <div className="min-w-64 flex-1">
                      <TagChipInput
                        value={values.tags}
                        showHelperText={false}
                        onChange={(nextTags) =>
                          handleFieldChange("tags", nextTags)
                        }
                      />
                    </div>
                  </CompactMetaLabel>

                  <CompactMetaLabel label="썸네일">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setShowThumbnailPicker(true)}
                        className="inline-flex h-10 w-10 items-center justify-center whitespace-nowrap rounded-[0.7rem] border border-border-3 bg-background-1 text-xs font-medium text-text-2 transition-colors hover:border-border-2 hover:text-text-1"
                        aria-label="에셋 갤러리"
                      >
                        <Icon
                          icon={galleryWideLinear}
                          width="14"
                          aria-hidden="true"
                        />
                      </button>
                      <div className="overflow-hidden rounded-[0.6rem] border border-border-3 bg-background-2">
                        {values.thumbnailUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element -- arbitrary admin preview URLs are allowed
                          <img
                            src={normalizeAssetUrl(values.thumbnailUrl)}
                            alt="썸네일 미리보기"
                            className="h-9 w-12 object-cover"
                          />
                        ) : (
                          <div className="flex h-9 w-12 items-center justify-center text-[10px] text-text-4">
                            없음
                          </div>
                        )}
                      </div>
                    </div>
                  </CompactMetaLabel>

                  <CompactMetaLabel label="상태">
                    <div className="flex items-center gap-1">
                      {(["draft", "published"] as const).map((status) => (
                        <button
                          key={status}
                          type="button"
                          onClick={() => {
                            if (status === "published") {
                              setShowPublishConfirm(true);

                              return;
                            }

                            handleFieldChange("status", status);
                          }}
                          className={cn(
                            "h-10 rounded-[0.55rem] px-3 text-xs font-medium transition-colors",
                            values.status === status
                              ? status === "published"
                                ? "bg-positive-1/12 text-positive-1"
                                : "bg-background-3 text-text-1"
                              : "border border-border-3 text-text-3 hover:bg-background-3 hover:text-text-1",
                          )}
                        >
                          {status === "draft" ? "작성중" : "발행"}
                        </button>
                      ))}
                    </div>
                  </CompactMetaLabel>

                  <CompactMetaLabel label="공개">
                    <VisibilityToggle
                      isPublic={values.visibility === "public"}
                      onToggle={() =>
                        handleFieldChange(
                          "visibility",
                          values.visibility === "public" ? "private" : "public",
                        )
                      }
                    />
                  </CompactMetaLabel>

                  <CompactMetaLabel label="검색">
                    <div className="flex items-center gap-2">
                      <SearchIndexableToggle
                        checked={!isPrivate && values.searchIndexable}
                        disabled={isPrivate}
                        onToggle={() =>
                          handleFieldChange(
                            "searchIndexable",
                            !values.searchIndexable,
                          )
                        }
                      />
                      <span className="whitespace-nowrap text-xs font-medium text-text-3">
                        {searchIndexLabel}
                      </span>
                    </div>
                  </CompactMetaLabel>

                  <CompactMetaLabel label="댓글 상태">
                    <div className="min-w-28">
                      <DropSelect
                        value={values.commentStatus}
                        options={commentStatusOptions}
                        ariaLabel="댓글 상태"
                        className="w-full"
                        triggerClassName="rounded-lg text-[13px] text-text-2 focus-visible:border-primary-1"
                        optionClassName="text-[13px] text-text-2"
                        onChange={(value) =>
                          handleFieldChange(
                            "commentStatus",
                            value as PostFormValues["commentStatus"],
                          )
                        }
                      />
                    </div>
                  </CompactMetaLabel>
                </div>
              </section>
            ) : null}

            {activeTab === "info" ? (
              <section className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
                <div className="grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_20rem]">
                  <div className="space-y-5">
                    <MetaFormRow label="카테고리">
                      <DropSelect
                        value={values.categoryId}
                        options={categoryOptions}
                        disabled={categoriesQuery.isPending}
                        ariaLabel="카테고리"
                        placeholder={
                          categoriesQuery.isPending
                            ? "카테고리 불러오는 중..."
                            : "카테고리 선택"
                        }
                        className="w-full"
                        triggerClassName="rounded-lg text-[13px] text-text-2 focus-visible:border-primary-1"
                        optionClassName="text-[13px] text-text-2"
                        onChange={(value) =>
                          handleFieldChange("categoryId", value)
                        }
                      />
                    </MetaFormRow>

                    <MetaFormRow label="태그">
                      <TagChipInput
                        value={values.tags}
                        onChange={(nextTags) =>
                          handleFieldChange("tags", nextTags)
                        }
                      />
                    </MetaFormRow>

                    <MetaFormRow label="공개 설정">
                      <div className="flex items-center gap-3">
                        <VisibilityToggle
                          isPublic={values.visibility === "public"}
                          onToggle={() =>
                            handleFieldChange(
                              "visibility",
                              values.visibility === "public"
                                ? "private"
                                : "public",
                            )
                          }
                        />
                        <span className="text-[13px] font-medium text-text-2">
                          공개
                        </span>
                      </div>
                    </MetaFormRow>

                    <MetaFormRow
                      label="검색엔진 노출"
                      labelSuffix={searchIndexLabel}
                    >
                      <div className="flex items-center gap-3">
                        <SearchIndexableToggle
                          checked={!isPrivate && values.searchIndexable}
                          disabled={isPrivate}
                          onToggle={() =>
                            handleFieldChange(
                              "searchIndexable",
                              !values.searchIndexable,
                            )
                          }
                        />
                        <span className="text-[13px] font-medium text-text-2">
                          {searchIndexLabel}
                        </span>
                      </div>
                    </MetaFormRow>

                    <MetaFormRow
                      label="댓글 상태"
                      labelSuffix={`${
                        COMMENT_STATUS_OPTIONS.find(
                          (option) => option.value === values.commentStatus,
                        )?.label ?? "열림"
                      }: ${getCommentStatusDescription(values.commentStatus)}`}
                    >
                      <div className="max-w-[14rem]">
                        <DropSelect
                          value={values.commentStatus}
                          options={commentStatusOptions}
                          ariaLabel="댓글 상태"
                          className="w-full"
                          triggerClassName="rounded-lg text-[13px] text-text-2 focus-visible:border-primary-1"
                          optionClassName="text-[13px] text-text-2"
                          onChange={(value) =>
                            handleFieldChange(
                              "commentStatus",
                              value as PostFormValues["commentStatus"],
                            )
                          }
                        />
                      </div>
                    </MetaFormRow>

                    <MetaFormRow label="썸네일">
                      <ThumbnailUploader
                        value={values.thumbnailUrl}
                        onFile={attachThumbnail}
                        attachment={
                          thumbnail.uploadId
                            ? pendingImages.get(thumbnail.uploadId)
                            : undefined
                        }
                        onCancelUpload={() => {
                          const { uploadId } = session
                            .getSnapshot()
                            .field(thumbnailField);
                          if (uploadId && !session.getSnapshot().readOnly)
                            queue.cancel(uploadId);
                        }}
                        onRetry={() => {
                          const { uploadId } = session
                            .getSnapshot()
                            .field(thumbnailField);
                          if (uploadId && !session.getSnapshot().readOnly)
                            queue.retry(uploadId);
                        }}
                        sessionAssets={currentPostAssets}
                        onChange={(nextValue) =>
                          handleFieldChange("thumbnailUrl", nextValue)
                        }
                      />
                    </MetaFormRow>

                    <MetaFormRow label="요약 (summary)">
                      <textarea
                        id="summary"
                        name="summary"
                        maxLength={200}
                        rows={3}
                        value={values.summary}
                        onChange={(event) =>
                          handleFieldChange("summary", event.target.value)
                        }
                        placeholder="글 목록에 표시될 요약문을 입력하세요"
                        aria-label="Summary"
                        className="w-full rounded-xl border border-border-3 bg-background-1 px-3 py-2.5 text-[13px] text-text-2 outline-none transition-colors placeholder:text-text-4 focus:border-primary-1"
                      />
                      <div className="mt-1.5 text-right text-[11px] text-text-4">
                        {values.summary.length} / 200자
                      </div>
                    </MetaFormRow>

                    <MetaFormRow label="설명 (description)">
                      <textarea
                        id="description"
                        name="description"
                        maxLength={300}
                        rows={4}
                        value={values.description}
                        onChange={(event) =>
                          handleFieldChange("description", event.target.value)
                        }
                        placeholder="검색엔진에 표시될 설명을 입력하세요"
                        aria-label="Description"
                        className="w-full rounded-xl border border-border-3 bg-background-1 px-3 py-2.5 text-[13px] text-text-2 outline-none transition-colors placeholder:text-text-4 focus:border-primary-1"
                      />
                      <div className="mt-1.5 text-right text-[11px] text-text-4">
                        {values.description.length} / 300자
                      </div>
                    </MetaFormRow>

                    <div className="border-t border-border-4 pt-5">
                      <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.18em] text-text-4">
                        글 목록 아이템 미리보기
                      </p>
                      <PostCardPreview
                        title={values.title}
                        categoryName={selectedCategoryName}
                        tags={values.tags}
                        thumbnailUrl={values.thumbnailUrl}
                        summary={values.summary}
                        visibility={values.visibility}
                        searchIndexable={values.searchIndexable}
                        status={values.status}
                      />
                    </div>
                  </div>

                  <div>
                    <div className="rounded-[1.1rem] border border-border-3 bg-background-2 p-4">
                      <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.18em] text-text-4">
                        글 목록 미리보기
                      </p>
                      <PostCardPreview
                        title={values.title}
                        categoryName={selectedCategoryName}
                        tags={values.tags}
                        thumbnailUrl={values.thumbnailUrl}
                        summary={values.summary}
                        visibility={values.visibility}
                        searchIndexable={values.searchIndexable}
                        status={values.status}
                        compact
                      />
                    </div>
                  </div>
                </div>
              </section>
            ) : null}

            <section
              hidden={!shouldRenderEditor}
              className={cn("min-h-0", activeTab === "all" ? "" : "flex-1")}
            >
              <div
                className={cn(
                  "grid min-h-0 gap-0 overflow-hidden bg-background-1",
                  activeTab === "all" ? "h-[42rem]" : "h-full",
                  shouldRenderInlinePreview
                    ? "lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
                    : "grid-cols-1",
                )}
              >
                <div className="min-h-0 min-w-0 h-full">
                  <MarkdownEditor
                    session={session}
                    pendingImageCount={pendingImageCount}
                    labelId="contentMdLabel"
                    value={previewContent}
                    onEditorReady={setEditorView}
                    onImageButtonClick={
                      ImageGallery ? () => setShowImageGallery(true) : undefined
                    }
                    onImageFiles={insertPendingFiles}
                    className="h-full min-h-0 [&_.cm-editor]:h-full [&_.cm-editor]:min-h-0 [&_.cm-scroller]:h-full [&_.cm-scroller]:min-h-0"
                  />
                </div>

                {shouldRenderInlinePreview ? (
                  <div className="h-full min-h-0 min-w-0 border-l border-border-3 bg-background-1">
                    <MarkdownPreview
                      value={previewContent}
                      editorView={editorView}
                      sourceValue={values.contentMd}
                      className="h-full min-h-0 rounded-none border-0"
                      headerTitle="미리보기"
                    />
                  </div>
                ) : null}
              </div>
            </section>
          </div>

          <div className="border-t border-border-3 bg-background-2 px-6 py-3">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
              <div className="flex flex-wrap items-center gap-3">
                {onCancel ? (
                  <button
                    type="button"
                    onClick={onCancel}
                    className={SECONDARY_BUTTON_CLASS}
                  >
                    {cancelLabel ?? "취소"}
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={mutation.isPending || isCategoryUnavailable}
                  onClick={() => submitWithIntent(secondaryAction.intent)}
                  className={SECONDARY_BUTTON_CLASS}
                >
                  <Icon icon={archiveLinear} width="16" aria-hidden="true" />
                  {secondaryAction.label}
                </button>
                <button
                  type="submit"
                  disabled={mutation.isPending || isCategoryUnavailable}
                  className={SECONDARY_BUTTON_CLASS}
                >
                  <Icon icon={disketteLinear} width="16" aria-hidden="true" />
                  {mutation.isPending && pendingIntent === "save"
                    ? "저장 중"
                    : "저장"}
                </button>
                {!isDesktopPreview &&
                (activeTab === "all" || activeTab === "editor-split") ? (
                  <button
                    type="button"
                    onClick={() => setShowPreviewModal(true)}
                    className={SECONDARY_BUTTON_CLASS}
                  >
                    <Icon icon={eyeLinear} width="16" aria-hidden="true" />
                    미리보기
                  </button>
                ) : null}
              </div>

              <div className="ml-auto flex flex-wrap items-center gap-3">
                {isDirty ? (
                  <span className="whitespace-nowrap text-xs text-text-4">
                    저장 전
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-text-4">
                    <Icon
                      icon={checkCircleLinear}
                      width="14"
                      className="text-positive-1"
                      aria-hidden="true"
                    />
                    저장된 내용
                  </span>
                )}
                <button
                  type="button"
                  disabled={mutation.isPending || isCategoryUnavailable}
                  onClick={() => setShowPublishConfirm(true)}
                  className={PRIMARY_BUTTON_CLASS}
                >
                  {mutation.isPending && pendingIntent !== null ? (
                    <Spinner size="sm" />
                  ) : (
                    <Icon icon={uploadLinear} width="16" aria-hidden="true" />
                  )}
                  {values.status === "published" ? "다시 발행" : "발행"}
                </button>
              </div>
            </div>
          </div>
        </fieldset>
      </form>

      <PublishConfirmModal
        isOpen={showPublishConfirm}
        isPending={mutation.isPending && pendingIntent === "publish"}
        onClose={() => {
          if (!mutation.isPending) {
            setShowPublishConfirm(false);
          }
        }}
        onConfirm={() => submitWithIntent("publish")}
      />

      <PreviewModal
        isOpen={showPreviewModal}
        title={values.title}
        value={previewContent}
        onClose={() => setShowPreviewModal(false)}
      />

      {ImageGallery ? (
        <ImageGallery
          isOpen={showImageGallery}
          onClose={() => setShowImageGallery(false)}
          onRestoreFocus={() => editorView?.focus()}
          onInsertAsset={insertExistingAsset}
          onSelectLocalFiles={insertPendingFiles}
        />
      ) : null}

      <AssetPickerModal
        isOpen={showThumbnailPicker}
        onClose={() => setShowThumbnailPicker(false)}
        priorityUrls={currentPostAssetUrls}
        sessionAssets={currentPostAssets}
        onSelect={(url) => {
          handleFieldChange("thumbnailUrl", toCanonicalAssetUrl(url));
          setShowThumbnailPicker(false);
          toast.success("에셋 갤러리에서 썸네일을 선택했습니다.");
        }}
      />
    </>
  );
}
