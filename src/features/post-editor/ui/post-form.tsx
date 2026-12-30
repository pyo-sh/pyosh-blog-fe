"use client";

import type { FormEvent, ReactNode } from "react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { history, isolateHistory } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { Icon } from "@iconify/react/offline";
import archiveLinear from "@iconify-icons/solar/archive-linear";
import checkCircleLinear from "@iconify-icons/solar/check-circle-linear";
import disketteLinear from "@iconify-icons/solar/diskette-linear";
import eyeLinear from "@iconify-icons/solar/eye-linear";
import galleryWideLinear from "@iconify-icons/solar/gallery-wide-linear";
import uploadLinear from "@iconify-icons/solar/upload-linear";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ImageGalleryModal } from "./image-gallery-modal";
import { MarkdownEditor } from "./markdown-editor";
import { MarkdownPreview } from "./markdown-preview";
import { PostCardPreview } from "./post-card-preview";
import { PreviewModal } from "./preview-modal";
import { PublishConfirmModal } from "./publish-confirm-modal";
import { TagChipInput } from "./tag-chip-input";
import { ThumbnailUploader } from "./thumbnail-uploader";
import {
  imageDestinations,
  imageUploadTargets,
  removeImageReferences,
} from "../lib/image-destinations";
import {
  AttachmentQueue,
  getPendingImageIds,
  validatePendingImageFile,
} from "../lib/image-handler";
import { insertMarkdownImage } from "../lib/markdown-commands";
import {
  mapPostToFormValues,
  type PostFormValues,
} from "../lib/post-form-values";
import {
  completedUploadChanges,
  insertUploadPlaceholders,
  pendingUploadRanges,
  replaceWithUploads,
  uploadRanges,
  uploadCompletion,
  resumeUploadCompletion,
  type UploadEditorSession,
} from "../lib/upload-placeholders";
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

interface PostFormProps {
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
  const hydrationRef = useRef({
    postId,
    signature: nextInitialSignature,
  });
  const [values, setValues] = useState<PostFormValues>(nextInitialValues);
  const [attachmentDisplaySource, setAttachmentDisplaySource] = useState(
    values.contentMd,
  );
  const [activeTab, setActiveTab] = useState<EditorTab>("all");
  const [isDirty, setIsDirty] = useState(false);
  const dirtyRef = useRef(isDirty);
  dirtyRef.current = isDirty;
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
  const valuesRef = useRef(values);
  valuesRef.current = values;
  const editorRef = useRef<EditorView | null>(null);
  const uploadSession = useRef<UploadEditorSession>({});
  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  const [thumbnailId, setThumbnailId] = useState<string | null>(null);
  const thumbnailIdRef = useRef<string | null>(null);
  const [invalidReferences, setInvalidReferences] = useState<
    InvalidAssetReference[]
  >([]);
  const fileReselectRef = useRef<HTMLInputElement | null>(null);
  const reselectTargetRef = useRef<{
    kind: "body" | "thumbnail";
    id: string;
  } | null>(null);
  const recoveryReferenceRef = useRef<InvalidAssetReference | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    queue.activate();

    return () => {
      mountedRef.current = false;
      queue.dispose();
    };
  }, [queue]);

  useEffect(() => {
    const recordChanged =
      mode === "edit" && hydrationRef.current.postId !== postId;
    const initialChanged =
      hydrationRef.current.signature !== nextInitialSignature;

    if (recordChanged || (!isDirty && initialChanged)) {
      thumbnailIdRef.current = null;
      setThumbnailId(null);
      uploadSession.current.state = undefined;
      valuesRef.current = nextInitialValues;
      setValues(nextInitialValues);
      setIsDirty(false);
      initialStatusRef.current = nextInitialValues.status;
      hydrationRef.current = {
        postId,
        signature: nextInitialSignature,
      };
    }
  }, [isDirty, mode, nextInitialSignature, nextInitialValues, postId]);

  useEffect(() => {
    if (!isDirty) {
      return;
    }

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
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

  function attachmentState(): EditorState | undefined {
    if (editorRef.current) return editorRef.current.state;
    // A refreshed document can arrive while the editor tab is detached. Recovery
    // must work immediately without requiring the user to mount the editor first.
    uploadSession.current.state ??= EditorState.create({
      doc: valuesRef.current.contentMd,
      extensions: [uploadRanges, history()],
    });

    return uploadSession.current.state;
  }

  function applyAttachmentEdit(spec: TransactionSpec) {
    const view = editorRef.current;
    if (view) {
      view.dispatch(spec);
      if (spec.changes) setAttachmentDisplaySource(view.state.doc.toString());
    } else {
      const state = uploadSession.current.state;
      if (!state) return;
      const next = state.update(spec).state;
      uploadSession.current.state = next;
      if (spec.changes) setAttachmentDisplaySource(next.doc.toString());
      valuesRef.current = {
        ...valuesRef.current,
        contentMd: next.doc.toString(),
      };
      setValues(valuesRef.current);
      setIsDirty(true);
    }
  }

  // The display scan can wait for a pause in typing. Submit and recovery use
  // the latest editor state, so a stale display cannot authorize an edit or save.
  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setAttachmentDisplaySource(values.contentMd);
    }, 180);

    return () => window.clearTimeout(timeout);
  }, [values.contentMd]);

  useEffect(() => {
    const state = attachmentState();
    queue.reconcile(
      values.contentMd,
      thumbnailId,
      state?.field(uploadRanges).map((range) => range.id) ?? [],
    );
  }, [queue, values.contentMd, thumbnailId, editorView]);

  useEffect(() => {
    if (savingRef.current) return;
    const state = attachmentState();
    if (state) {
      const changes = completedUploadChanges(state, pendingImages);
      if (changes.length)
        applyAttachmentEdit({
          changes,
          annotations: [isolateHistory.of("full"), uploadCompletion.of(true)],
        });
    }
    const thumbnail = thumbnailIdRef.current
      ? pendingImages.get(thumbnailIdRef.current)
      : undefined;
    if (thumbnail?.uploadedUrl) {
      // A completion belongs to the current selection once; it is never a value synchronizer.
      thumbnailIdRef.current = null;
      setThumbnailId(null);
      valuesRef.current = {
        ...valuesRef.current,
        thumbnailUrl: thumbnail.uploadedUrl,
      };
      setValues(valuesRef.current);
    }
  }, [queue, pendingImages, values.contentMd, thumbnailId, editorView]);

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
    mutationFn: async (nextValues: PostFormValues) => {
      const payload = buildPayload(nextValues);

      if (mode === "edit") {
        if (postId === undefined) {
          throw new Error("수정할 글 ID가 없습니다.");
        }

        return updatePost(postId, payload);
      }

      return createPost(payload);
    },
    onSuccess: async (post) => {
      if (!mountedRef.current) {
        await invalidateSavedPost(post.id);

        return;
      }
      thumbnailIdRef.current = null;
      setThumbnailId(null);
      const persistedValues = mapPostToFormValues(post);
      valuesRef.current = persistedValues;
      setValues(persistedValues);
      setInvalidReferences([]);
      dirtyRef.current = false;
      setIsDirty(false);
      initialStatusRef.current = persistedValues.status;
      setPendingIntent(null);
      setShowPublishConfirm(false);
      hydrationRef.current = {
        postId,
        signature: nextInitialSignature,
      };
      await invalidateSavedPost(post.id);
      if (mountedRef.current) onSuccess?.(post);
    },
    onSettled: () => {
      savingRef.current = false;
    },
    onError: (error) => {
      if (!mountedRef.current) return;
      setShowPublishConfirm(false);
      if (error instanceof ApiResponseError && error.invalidReferences) {
        setInvalidReferences(error.invalidReferences);
        setSubmitError(
          "사용할 수 없는 이미지가 있습니다. 아래 항목을 다시 선택하거나 주소를 교체·제거하세요.",
        );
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
  const previewContent = values.contentMd;
  const shouldScanAssetUrls = pendingImages.size > 0 || showThumbnailPicker;
  const currentPostAssetUrls = useMemo(
    () =>
      shouldScanAssetUrls
        ? extractMarkdownImageUrls(attachmentDisplaySource)
        : [],
    [attachmentDisplaySource, shouldScanAssetUrls],
  );
  const unownedPendingIds = useMemo(
    () => [
      ...getPendingImageIds(attachmentDisplaySource),
      ...pendingUploadRanges(attachmentDisplaySource).map(({ id }) => id),
    ],
    [attachmentDisplaySource],
  );
  const currentPostAssetUrlSet = useMemo(
    () => new Set(currentPostAssetUrls),
    [currentPostAssetUrls],
  );
  const ownedPendingIds = new Set(
    attachmentState()
      ?.field(uploadRanges)
      .map((range) => range.id) ?? [],
  );
  const pendingIds = [...new Set([...ownedPendingIds, ...unownedPendingIds])];
  const currentPostAssets = [...pendingImages.values()].flatMap((image) =>
    image.asset &&
    (image.kind === "body"
      ? currentPostAssetUrlSet.has(image.uploadedUrl!) ||
        pendingIds.includes(image.id)
      : image.id === thumbnailId)
      ? [{ ...image.asset, createdAt: new Date().toISOString() }]
      : [],
  );
  const pendingImageCount = pendingIds.length;
  const visibleAttachmentIds = [
    ...new Set([
      ...pendingIds,
      ...[...pendingImages.values()]
        .filter(
          (image) =>
            image.kind === "body" &&
            image.uploadedUrl &&
            currentPostAssetUrls.includes(image.uploadedUrl),
        )
        .map((image) => image.id),
      ...(thumbnailId ? [thumbnailId] : []),
    ]),
  ];
  const handleFieldChange = <Key extends keyof PostFormValues>(
    key: Key,
    value: PostFormValues[Key],
  ) => {
    if (savingRef.current) return;
    if (key === "thumbnailUrl") {
      setInvalidReferences((current) =>
        current.filter((reference) => reference.field !== "thumbnailUrl"),
      );
      if (thumbnailIdRef.current) queue.remove(thumbnailIdRef.current);
      thumbnailIdRef.current = null;
      setThumbnailId(null);
    }
    setIsDirty(true);
    valuesRef.current = { ...valuesRef.current, [key]: value };
    setValues(valuesRef.current);
  };

  function attachThumbnail(file: File) {
    if (savingRef.current) return;
    const error = validatePendingImageFile(file);
    if (error) {
      toast.error(error);

      return;
    }
    try {
      setInvalidReferences((current) =>
        current.filter((reference) => reference.field !== "thumbnailUrl"),
      );
      if (thumbnailIdRef.current) queue.remove(thumbnailIdRef.current);
      const image = queue.add(file, "thumbnail", {
        displayName: file.name.replace(/\.[^./\\]+$/, ""),
        categoryId: findAssetCategoryByKey(
          assetCategoriesQuery.data ?? [],
          "thumbnail",
        )?.id,
      });
      thumbnailIdRef.current = image.id;
      setThumbnailId(image.id);
      valuesRef.current = { ...valuesRef.current, thumbnailUrl: "" };
      setValues(valuesRef.current);
      setIsDirty(true);
    } catch (error) {
      toast.error(getErrorMessage(error, "첨부할 수 없습니다."));
    }
  }

  function insertPendingFiles(files: FileList | File[]) {
    const view = editorRef.current;
    if (!view || savingRef.current) return;
    const next = [];
    for (const file of Array.from(files)) {
      const error = validatePendingImageFile(file);
      if (error) {
        toast.error(error);
        continue;
      }
      next.push(
        queue.add(file, "body", {
          displayName: file.name.replace(/\.[^./\\]+$/, ""),
          categoryId: findAssetCategoryByKey(
            assetCategoriesQuery.data ?? [],
            "default",
          )?.id,
        }),
      );
    }
    insertUploadPlaceholders(view, next);
    setShowImageGallery(false);
  }

  function removeAttachment(id: string, unresolved: boolean) {
    const state = attachmentState();
    if (!state) return;
    const source = state.doc.toString();
    // Removal is explicit, including a marker temporarily inside incomplete syntax.
    const record = queue.getSnapshot().get(id);
    const image = record?.kind === "body" ? record : undefined;
    const markerChanges = [
      ...removeImageReferences(source, [`pending-upload:${id}`]),
      ...pendingUploadRanges(source, state.field(uploadRanges))
        .filter((range) => range.id === id)
        .map(({ from, to }) => ({ from, to, insert: "" })),
    ].sort((a, b) => a.from - b.from);
    // A recovery row represents unresolved markers. Removing a copied marker
    // must not remove the completed image that happens to share its upload ID.
    const changes =
      unresolved || markerChanges.length
        ? markerChanges
        : removeImageReferences(
            source,
            image?.uploadedUrl ? [image.uploadedUrl] : [],
          );
    if (!changes.length) return;
    applyAttachmentEdit({ changes, annotations: isolateHistory.of("full") });
    if (image) queue.remove(id);
  }

  function reselectAttachment(
    file: File,
    target: { kind: "body" | "thumbnail"; id: string },
  ) {
    const { id } = target;
    const old = pendingImages.get(id);
    if (target.kind === "thumbnail") {
      attachThumbnail(file);

      return;
    }
    const error = validatePendingImageFile(file);
    if (error) {
      toast.error(error);

      return;
    }
    const state = attachmentState();
    if (!state) return;
    const source = state.doc.toString();
    const targets = [
      ...imageUploadTargets(source, `pending-upload:${id}`),
      ...pendingUploadRanges(source, state.field(uploadRanges)).filter(
        (range) => range.id === id,
      ),
    ].sort((a, b) => a.from - b.from);
    if (!targets.length) return;
    const next = queue.add(file);
    applyAttachmentEdit(replaceWithUploads(state, targets, [next]));
    if (old?.kind !== "thumbnail") queue.remove(id);
  }

  function repairReference(reference: InvalidAssetReference, file?: File) {
    if (savingRef.current) return;
    if (reference.field === "thumbnailUrl") {
      if (
        toCanonicalAssetUrl(valuesRef.current.thumbnailUrl.trim()) !==
        toCanonicalAssetUrl(reference.url)
      )
        return;
      if (file) attachThumbnail(file);
      else handleFieldChange("thumbnailUrl", "");
    } else {
      const error = file ? validatePendingImageFile(file) : null;
      if (error) {
        toast.error(error);

        return;
      }
      const state = attachmentState();
      if (!state) return;
      const source = state.doc.toString();
      const targets = imageUploadTargets(source, reference.url);
      if (!targets.length) return;
      if (file) {
        const image = queue.add(file);
        applyAttachmentEdit(replaceWithUploads(state, targets, [image]));
      } else
        applyAttachmentEdit({
          changes: targets.map(({ from, to }) => ({ from, to, insert: "" })),
          annotations: isolateHistory.of("full"),
        });
    }
    setInvalidReferences((current) =>
      current.filter((item) => item !== reference),
    );
  }

  function insertExistingAsset(asset: Asset) {
    if (!editorView || savingRef.current) {
      return;
    }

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
    if (savingRef.current) return;
    const latest = valuesRef.current;
    const unresolved =
      getPendingImageIds(latest.contentMd).length ||
      pendingUploadRanges(
        latest.contentMd,
        attachmentState()?.field(uploadRanges),
      ).length;
    const thumbnail = thumbnailIdRef.current
      ? queue.getSnapshot().get(thumbnailIdRef.current)
      : undefined;
    if (unresolved || (thumbnail && thumbnail.status !== "uploaded")) {
      if (unresolved) setAttachmentDisplaySource(latest.contentMd);
      rejectSubmission(
        "첨부가 완료되지 않았습니다. 이미지 전송을 기다리거나 재시도·파일 재선택·제거 후 저장하세요.",
      );

      return;
    }
    const thumbnailUrl = thumbnail?.uploadedUrl ?? latest.thumbnailUrl;
    if (/^pending-upload:/i.test(thumbnailUrl.trim())) {
      rejectSubmission(
        "썸네일에 미완료 첨부 주소가 남아 있습니다. 정보 탭에서 파일을 다시 선택하거나 URL을 교체·삭제한 뒤 저장하세요.",
      );
      setActiveTab("info");

      return;
    }
    const nextStatus =
      intent === "publish"
        ? "published"
        : intent === "archive"
          ? "archived"
          : intent === "restore-draft" || intent === "unpublish"
            ? "draft"
            : values.status === "published" &&
                initialStatusRef.current !== "published"
              ? "draft"
              : values.status;
    const nextValues: PostFormValues = {
      ...latest,
      thumbnailUrl,
      status: nextStatus,
    };

    if (nextValues.categoryId === null) {
      rejectSubmission("카테고리를 선택하세요.");

      return;
    }

    if (!nextValues.title.trim()) {
      rejectSubmission("제목을 입력하세요.");

      return;
    }

    if (nextValues.title.trim().length > 200) {
      rejectSubmission("제목은 200자 이하로 입력하세요.");

      return;
    }

    if (nextValues.summary.length > 200) {
      rejectSubmission("summary는 200자 이하로 입력하세요.");

      return;
    }

    if (nextValues.description.length > 300) {
      rejectSubmission("description은 300자 이하로 입력하세요.");

      return;
    }

    setSubmitError(null);
    setPendingIntent(intent);
    setInvalidReferences([]);
    savingRef.current = true;
    mutation.mutate(nextValues);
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
        <fieldset disabled={mutation.isPending} className="contents">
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
            {visibleAttachmentIds.map((id) => {
              const record = pendingImages.get(id);
              const image =
                pendingIds.includes(id) && record?.kind === "thumbnail"
                  ? undefined
                  : record;
              const unownedMarker =
                pendingIds.includes(id) && !ownedPendingIds.has(id);

              return (
                <div
                  key={id}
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
                    ownedPendingIds.has(id) &&
                    image.kind === "body" && (
                      <button
                        type="button"
                        onClick={() => {
                          applyAttachmentEdit({
                            effects: resumeUploadCompletion.of(id),
                          });
                          const state = attachmentState();
                          if (state) {
                            const changes = completedUploadChanges(
                              state,
                              queue.getSnapshot(),
                            );
                            if (changes.length)
                              applyAttachmentEdit({
                                changes,
                                annotations: [
                                  isolateHistory.of("full"),
                                  uploadCompletion.of(true),
                                ],
                              });
                            else
                              toast.error(
                                "코드나 예제 안의 첨부입니다. 해당 문맥을 해제하거나 첨부를 제거하세요.",
                              );
                          }
                        }}
                      >
                        본문에 반영
                      </button>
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
                        reselectTargetRef.current = {
                          kind: pendingIds.includes(id)
                            ? "body"
                            : (image?.kind ?? "body"),
                          id,
                        };
                        fileReselectRef.current?.click();
                      }}
                    >
                      파일 다시 선택
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      image?.kind === "thumbnail"
                        ? handleFieldChange("thumbnailUrl", "")
                        : removeAttachment(id, pendingIds.includes(id))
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
            {invalidReferences.map((reference, index) => (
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
                          thumbnailId
                            ? pendingImages.get(thumbnailId)
                            : undefined
                        }
                        onCancelUpload={() => {
                          if (thumbnailId) queue.cancel(thumbnailId);
                        }}
                        onRetry={() => {
                          if (thumbnailId) queue.retry(thumbnailId);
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

            {shouldRenderEditor ? (
              <section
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
                      uploadSession={uploadSession.current}
                      pendingImageCount={pendingImageCount}
                      labelId="contentMdLabel"
                      value={values.contentMd}
                      readOnly={mutation.isPending}
                      onEditorReady={(view) => {
                        editorRef.current = view;
                        setEditorView(view);
                      }}
                      onChange={(value) =>
                        handleFieldChange("contentMd", value)
                      }
                      onImageButtonClick={() => setShowImageGallery(true)}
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
            ) : null}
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

      <ImageGalleryModal
        isOpen={showImageGallery}
        onClose={() => setShowImageGallery(false)}
        onSelectAsset={insertExistingAsset}
        onSelectLocalFiles={insertPendingFiles}
      />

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
