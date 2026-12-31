import { history } from "@codemirror/commands";
import {
  Compartment,
  EditorState,
  StateEffect,
  StateField,
  Transaction,
  type Extension,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  addAttachmentRanges,
  attachmentHistory,
  attachmentRanges,
  blockRange,
  completeRange,
  legacyAttachmentComments,
  removeRanges,
  resumeRanges,
  type AttachmentRange,
  type AttachmentTarget,
} from "./attachment-ranges";
import {
  imageUploadTargets,
  removeImageReferences,
} from "./image-destinations";
import {
  getPendingImageIds,
  type AttachmentQueue,
  type PendingImage,
} from "./image-handler";

interface Thumbnail {
  url: string;
  uploadId: string | null;
}

const setThumbnail = StateEffect.define<Thumbnail>();
export const thumbnailField = StateField.define<Thumbnail>({
  create: () => ({ url: "", uploadId: null }),
  update(value, transaction) {
    return (
      transaction.effects.find((effect) => effect.is(setThumbnail))?.value ??
      value
    );
  },
});

interface EditorContent {
  contentMd: string;
  thumbnailUrl: string;
}

type SaveResult =
  | { status: "locked" | "pending" | "legacy-thumbnail" }
  | { status: "ready"; content: EditorContent };

function markdownImage(alt: string, url: string) {
  const escaped = alt.replace(/[\\\[\]]/g, "\\$&").replace(/[\r\n]+/g, " ");

  return `![${escaped}](${url})`;
}

/** Owns the current EditorState, with or without a mounted EditorView. */
export class PostEditSession {
  private state: EditorState;
  private view: EditorView | undefined;
  private viewConfig = new Compartment();
  private viewExtensions: Extension = [];
  private lock = new Compartment();
  private listeners = new Set<() => void>();
  private nextRangeKey = 0;
  private syncQueued = false;
  private unsubscribeQueue: (() => void) | undefined;
  private baseline: EditorContent;

  constructor(
    content: EditorContent,
    private queue: AttachmentQueue,
  ) {
    this.state = this.createState(content);
    this.baseline = { ...content, contentMd: this.state.doc.toString() };
  }

  start() {
    this.unsubscribeQueue = this.queue.subscribe(this.scheduleSync);
    this.queue.activate();
  }

  stop() {
    this.unsubscribeQueue?.();
    this.unsubscribeQueue = undefined;
    this.queue.dispose();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.state;

  mount(parent: HTMLElement, extensions: Extension) {
    this.viewExtensions = extensions;
    this.state = this.state.update({
      effects: this.viewConfig.reconfigure(extensions),
    }).state;
    const view = new EditorView({
      state: this.state,
      parent,
      dispatchTransactions: (transactions, target) => {
        if (target !== this.view) return;
        if (this.state.readOnly && transactions.some((tr) => tr.docChanged))
          return;
        target.update(transactions);
        this.accept(target.state);
      },
    });
    this.view = view;

    return view;
  }

  unmount(view: EditorView) {
    if (this.view === view) this.view = undefined;
    view.destroy();
  }

  isDirty(state: EditorState) {
    const { url, uploadId } = state.field(thumbnailField);

    return (
      state.doc.toString() !== this.baseline.contentMd ||
      url !== this.baseline.thumbnailUrl ||
      uploadId !== null ||
      state.field(attachmentRanges).length > 0
    );
  }

  reset(content: EditorContent) {
    const state = this.createState(content, this.state.readOnly);
    this.baseline = { ...content, contentMd: state.doc.toString() };
    this.view?.setState(state);
    this.accept(state);
  }

  acceptSaved(content: EditorContent) {
    this.baseline = content;
    if (this.state.doc.toString() !== content.contentMd) {
      this.reset(content);

      return;
    }
    this.dispatch({
      effects: setThumbnail.of({ url: content.thumbnailUrl, uploadId: null }),
      annotations: Transaction.addToHistory.of(false),
    });
  }

  setThumbnail(url: string) {
    if (!this.state.readOnly) this.applyThumbnail({ url, uploadId: null });
  }

  attachThumbnail(image: PendingImage) {
    if (!this.state.readOnly) {
      const { url } = this.state.field(thumbnailField);
      this.applyThumbnail({ url, uploadId: image.id });
    }
  }

  discardThumbnailUpload(id: string) {
    if (this.state.readOnly) return;
    const { url, uploadId } = this.state.field(thumbnailField);
    if (uploadId === id) this.applyThumbnail({ url, uploadId: null });
  }

  insert(images: readonly PendingImage[]) {
    if (this.state.readOnly || !images.length) return;
    const { from, to } = this.state.selection.main;
    const owned = this.state.field(attachmentRanges);
    const overlap = owned.filter((range) => range.from < to && range.to > from);
    const anchor = Math.max(to, ...overlap.map((range) => range.to));
    const start = overlap.length ? anchor : from;
    const selected = this.state.sliceDoc(start, anchor).trim();
    this.track(
      images.map((image, index) => ({
        image,
        target: {
          kind: "insert",
          from: index === 0 ? start : anchor,
          to: anchor,
          alt: (index === 0 && selected) || image.alt,
          separator: index > 0 ? "\n" : "",
        },
      })),
      [],
      anchor,
    );
    this.view?.focus();
  }

  imageTargets(url: string): AttachmentTarget[] {
    const ranges = this.state.field(attachmentRanges);

    return imageUploadTargets(this.state.doc.toString(), url)
      .filter(
        ({ from, to }) =>
          !ranges.some((range) => range.from < to && range.to > from),
      )
      .map(({ from, to, reference }) => ({
        from,
        to,
        kind: "image",
        url,
        reference,
      }));
  }

  legacyTargets(id: string): AttachmentTarget[] {
    const url = `pending-upload:${id}`;
    const source = this.state.doc.toString();
    const tracked = this.state.field(attachmentRanges);

    return [
      ...this.imageTargets(url),
      ...legacyAttachmentComments(source)
        .filter(
          (range) =>
            range.id === id &&
            !tracked.some(
              ({ from, to }) => from === range.from && to === range.to,
            ),
        )
        .map(
          ({ from, to }): AttachmentTarget => ({ from, to, kind: "legacy" }),
        ),
    ];
  }

  track(
    entries: ReadonlyArray<{ image: PendingImage; target: AttachmentTarget }>,
    replaced: readonly number[] = [],
    cursor?: number,
  ) {
    if (this.state.readOnly || !entries.length) return;
    const ranges = entries.map(({ image, target }) => ({
      ...target,
      key: ++this.nextRangeKey,
      order: target.order ?? this.nextRangeKey,
      uploadId: image.id,
      label: `${image.alt} · 첨부`,
    }));
    this.dispatch({
      ...addAttachmentRanges(ranges, replaced),
      selection: cursor === undefined ? undefined : { anchor: cursor },
    });
  }

  removeAttachment(id: string, legacy: boolean) {
    if (this.state.readOnly) return;
    const owned = this.state
      .field(attachmentRanges)
      .filter((range) => range.uploadId === id);
    const source = this.state.doc.toString();
    if (legacy) {
      this.removeTargets(this.legacyTargets(id));
    } else if (owned.length) {
      this.dispatch({
        effects: removeRanges.of(owned.map(({ key }) => key)),
        annotations: attachmentHistory,
      });
      this.queue.remove(id);
    } else {
      const url = this.queue.getSnapshot().get(id)?.uploadedUrl;
      if (url) this.removeTargets(removeImageReferences(source, [url]));
    }
  }

  removeTargets(targets: ReadonlyArray<Pick<AttachmentTarget, "from" | "to">>) {
    if (this.state.readOnly || !targets.length) return;
    this.dispatch({
      changes: targets.map(({ from, to }) => ({ from, to })),
      annotations: attachmentHistory,
    });
  }

  reselectTargets(id: string, legacy: boolean) {
    if (legacy) return { targets: this.legacyTargets(id), replaced: [] };
    const ranges = this.state
      .field(attachmentRanges)
      .filter((range) => range.uploadId === id);

    return { targets: ranges, replaced: ranges.map(({ key }) => key) };
  }

  resume(id: string) {
    if (this.state.readOnly) return;
    this.dispatch({
      effects: resumeRanges.of(id),
      annotations: Transaction.addToHistory.of(false),
    });
    this.syncUploads();
  }

  moveToCursor(id: string) {
    if (this.state.readOnly) return false;
    const range = this.state
      .field(attachmentRanges)
      .find(
        (item) =>
          item.uploadId === id && item.kind === "insert" && item.blocked,
      );
    const image = this.queue.getSnapshot().get(id);
    if (!range || !image?.uploadedUrl) return false;
    const pos = this.state.selection.main.head;
    if (
      this.state
        .field(attachmentRanges)
        .some(({ from, to }) => from < pos && pos < to)
    )
      return false;
    const moved = {
      ...range,
      from: pos,
      to: pos,
      separator: "",
      key: ++this.nextRangeKey,
      paused: false,
      blocked: false,
    };
    if (!this.uploadEdit(moved, image.uploadedUrl, image.alt)) return false;
    this.dispatch(addAttachmentRanges([moved], [range.key]));
    this.syncUploads();

    return true;
  }

  beginSave(): SaveResult {
    if (this.state.readOnly) return { status: "locked" };
    this.syncUploads();
    const { url, uploadId } = this.state.field(thumbnailField);
    const contentMd = this.state.doc.toString();
    if (
      uploadId ||
      this.state.field(attachmentRanges).length ||
      getPendingImageIds(contentMd).length ||
      legacyAttachmentComments(contentMd).length
    )
      return { status: "pending" };
    if (/^pending-upload:/i.test(url.trim()))
      return { status: "legacy-thumbnail" };

    this.dispatch({
      effects: this.lock.reconfigure(this.lockExtensions(true)),
    });

    return { status: "ready", content: { contentMd, thumbnailUrl: url } };
  }

  endSave() {
    if (this.state.readOnly) {
      this.dispatch({
        effects: this.lock.reconfigure(this.lockExtensions(false)),
      });
    }
  }

  private createState(content: EditorContent, locked = false) {
    return EditorState.create({
      doc: content.contentMd,
      extensions: [
        history(),
        attachmentRanges,
        thumbnailField.init(() => ({
          url: content.thumbnailUrl,
          uploadId: null,
        })),
        this.lock.of(this.lockExtensions(locked)),
        this.viewConfig.of(this.viewExtensions),
      ],
    });
  }

  private lockExtensions(locked: boolean) {
    return [EditorState.readOnly.of(locked), EditorView.editable.of(!locked)];
  }

  private accept(state: EditorState) {
    const previous = this.state;
    this.state = state;
    if (
      previous.doc !== state.doc ||
      previous.field(attachmentRanges) !== state.field(attachmentRanges) ||
      previous.field(thumbnailField) !== state.field(thumbnailField) ||
      previous.readOnly !== state.readOnly
    ) {
      this.listeners.forEach((listener) => listener());
      this.scheduleSync();
    }
  }

  private dispatch(spec: TransactionSpec) {
    const transaction = this.state.update(spec);
    if (this.view) this.view.dispatch(transaction);
    else this.accept(transaction.state);
  }

  private scheduleSync = () => {
    if (this.syncQueued) return;
    this.syncQueued = true;
    queueMicrotask(() => {
      this.syncQueued = false;
      if (this.unsubscribeQueue) this.syncUploads();
    });
  };

  private applyThumbnail(thumbnail: Thumbnail) {
    const previous = this.state.field(thumbnailField);
    this.dispatch({
      effects: setThumbnail.of(thumbnail),
      annotations: Transaction.addToHistory.of(false),
    });
    if (previous.uploadId && previous.uploadId !== thumbnail.uploadId) {
      this.queue.remove(previous.uploadId);
    }
  }

  private uploadEdit(range: AttachmentRange, url: string, alt: string) {
    const { from, to } = range;
    const source = this.state.doc.toString();
    let imageFrom = from;
    let changes = { from, to, insert: "" };
    if (range.kind === "image" && range.url !== undefined) {
      const target = imageUploadTargets(source, range.url).find(
        (usage) => usage.from === from && usage.to === to,
      );
      if (!target) return;
      changes = {
        from: target.replaceFrom,
        to: target.replaceTo,
        insert: target.reference ? `(${url}${target.imageSuffix}` : url,
      };
    } else {
      const separator = range.separator ?? "";
      changes.insert = separator + markdownImage(range.alt ?? alt, url);
      imageFrom += separator.length;
    }
    const proposed =
      source.slice(0, changes.from) + changes.insert + source.slice(changes.to);
    const imageEnd = to + changes.insert.length - (changes.to - changes.from);
    if (
      !imageUploadTargets(proposed, url).some(
        (usage) => usage.from === imageFrom && usage.to === imageEnd,
      )
    )
      return;

    return changes;
  }

  private applyUpload(range: AttachmentRange, url: string, alt: string) {
    const changes = this.uploadEdit(range, url, alt);
    if (changes) {
      this.dispatch({
        changes,
        effects: completeRange.of(range.key),
        annotations: attachmentHistory,
      });
    } else if (!range.blocked) {
      this.dispatch({
        effects: blockRange.of(range.key),
        annotations: Transaction.addToHistory.of(false),
      });
    }
  }

  private syncUploads() {
    if (this.state.readOnly) return;
    const current = this.state.field(attachmentRanges);
    const thumbnail = this.state.field(thumbnailField);
    this.queue.reconcile(
      thumbnail.uploadId,
      new Set(current.map(({ uploadId }) => uploadId)),
    );
    const uploads = this.queue.getSnapshot();
    for (const { key } of current) {
      const range = this.state
        .field(attachmentRanges)
        .find((item) => item.key === key);
      if (!range || range.paused) continue;
      const uploaded = uploads.get(range.uploadId);
      if (uploaded?.uploadedUrl)
        this.applyUpload(range, uploaded.uploadedUrl, uploaded.alt);
    }
    const url =
      thumbnail.uploadId && uploads.get(thumbnail.uploadId)?.uploadedUrl;
    if (url) this.applyThumbnail({ url, uploadId: null });
  }
}
