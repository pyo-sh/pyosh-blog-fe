import { invertedEffects, isolateHistory } from "@codemirror/commands";
import { markdownLanguage } from "@codemirror/lang-markdown";
import {
  EditorState,
  Annotation,
  StateEffect,
  StateField,
  type ChangeDesc,
} from "@codemirror/state";
import type { PendingImage } from "./image-handler";
import type { EditorView } from "@codemirror/view";

export interface UploadRange {
  altOverride?: string;
  paused?: boolean;
  imagePrefix?: string;
  imageSuffix?: string;
  id: string;
  from: number;
  to: number;
}
export interface UploadEditorSession {
  state?: EditorState;
}
export const uploadCompletion = Annotation.define<boolean>();
export const resumeUploadCompletion = StateEffect.define<string>();
export const uploadComment = (id: string) => `<!-- pyosh-upload:${id} -->`;
const mapRanges = (ranges: readonly UploadRange[], changes: ChangeDesc) =>
  ranges.map((range) => ({
    ...range,
    from: changes.mapPos(range.from, 1),
    to: changes.mapPos(range.to, -1),
  }));

export const setUploadRanges = StateEffect.define<readonly UploadRange[]>({
  map: mapRanges,
});
// History stores a deleted range as an anchor in the current document. Its end
// may be beyond that document until undo restores the text, so only map anchors.
interface DeletedUploadRange {
  range: UploadRange;
  anchor: number;
  offset: number;
  pauseOnRestore: boolean;
}
const restoreUploadRanges = StateEffect.define<readonly DeletedUploadRange[]>({
  map: (ranges, changes) =>
    ranges.map((entry) => ({
      ...entry,
      anchor: changes.mapPos(entry.anchor, -1),
    })),
});
export const uploadRanges: StateField<readonly UploadRange[]> =
  StateField.define<readonly UploadRange[]>({
    create: () => [],
    update(ranges, transaction) {
      let next = mapRanges(ranges, transaction.changes);
      for (const effect of transaction.effects)
        if (effect.is(setUploadRanges)) next = [...effect.value];
        else if (effect.is(restoreUploadRanges)) {
          for (const {
            range,
            anchor,
            offset,
            pauseOnRestore,
          } of effect.value) {
            const from = transaction.changes.mapPos(anchor, -1) + offset;
            next.push({
              ...range,
              ...(pauseOnRestore && transaction.isUserEvent("undo")
                ? { paused: true }
                : {}),
              from,
              to: from + uploadComment(range.id).length,
            });
          }
        } else if (effect.is(resumeUploadCompletion)) {
          next = next.map((range) => {
            if (range.id !== effect.value) return range;
            const { paused: _paused, ...resumed } = range;

            return resumed;
          });
        }

      return next.filter(
        (range) =>
          range.from < range.to &&
          range.to <= transaction.newDoc.length &&
          transaction.newDoc.sliceString(range.from, range.to) ===
            uploadComment(range.id),
      );
    },
    provide: () =>
      invertedEffects.of((transaction) => {
        if (!transaction.docChanged) return [];
        const removed = transaction.startState
          .field(uploadRanges)
          .filter((range) => {
            const from = transaction.changes.mapPos(range.from, 1);
            const to = transaction.changes.mapPos(range.to, -1);

            return (
              from >= to ||
              transaction.newDoc.sliceString(from, to) !==
                uploadComment(range.id)
            );
          })
          .map((range) => {
            let anchor = transaction.changes.mapPos(range.from, -1);
            let offset = 0;
            transaction.changes.iterChangedRanges((fromA, toA, fromB) => {
              if (fromA <= range.from && range.from < toA) {
                anchor = fromB;
                offset = range.from - fromA;
              }
            });

            return {
              range,
              anchor,
              offset,
              pauseOnRestore: transaction.annotation(uploadCompletion) === true,
            };
          });

        return removed.length ? [restoreUploadRanges.of(removed)] : [];
      }),
  });

function isCommentContext(
  tree: ReturnType<typeof markdownLanguage.parser.parse>,
  from: number,
) {
  let node = tree.resolveInner(from, 1);
  let comment = false;
  for (; node; node = node.parent!) {
    if (
      [
        "Image",
        "LinkReference",
        "FencedCode",
        "CodeBlock",
        "InlineCode",
      ].includes(node.name)
    )
      return false;
    if (["Comment", "CommentBlock"].includes(node.name)) comment = true;
  }

  return comment;
}

interface UploadSourceAnalysis {
  source: string;
  tree: ReturnType<typeof markdownLanguage.parser.parse>;
  reserved?: UploadRange[];
}
// Progress and React renders reuse source-only results. Retain at most two
// documents, including the raw form value and CodeMirror's normalized text.
const sourceCache: UploadSourceAnalysis[] = [];
function analyzeUploadSource(source: string) {
  const cached = sourceCache.find((entry) => entry.source === source);
  if (cached) return cached;
  const analysis: UploadSourceAnalysis = {
    source,
    tree: markdownLanguage.parser.parse(source),
  };
  sourceCache.unshift(analysis);
  if (sourceCache.length > 2) sourceCache.pop();

  return analysis;
}

/** Reserved comments pasted as text never acquire ownership or trigger a replacement. */
export function reservedUploadRanges(source: string): UploadRange[] {
  if (!source.includes("<!-- pyosh-upload:")) return [];
  const analysis = analyzeUploadSource(source);
  if (analysis.reserved) return analysis.reserved;
  const ranges: UploadRange[] = [];
  const tree = analysis.tree;
  const cursor = tree.cursor();
  do {
    if (
      !["Comment", "CommentBlock"].includes(cursor.name) ||
      !isCommentContext(tree, cursor.from)
    )
      continue;
    // Parse each actual comment separately. A literal opener in inline code
    // cannot consume a later comment and hide its unresolved attachment.
    const text = source.slice(cursor.from, cursor.to);
    for (const match of text.matchAll(/<!--([\s\S]*?)-->/g)) {
      const reserved = /^ pyosh-upload:([\s\S]*)$/.exec(match[1]);
      if (!reserved) continue;
      const from = cursor.from + match.index!;
      ranges.push({ id: reserved[1].trim(), from, to: from + match[0].length });
    }
  } while (cursor.next());

  analysis.reserved = ranges;

  return ranges;
}

export function pendingUploadRanges(
  source: string,
  owned: readonly UploadRange[] = [],
) {
  const ranges = new Map(
    reservedUploadRanges(source).map((range) => [range.from, range]),
  );
  for (const range of owned) ranges.set(range.from, range);

  return [...ranges.values()].sort((a, b) => a.from - b.from);
}

export function completedUploadChanges(
  state: EditorState,
  images: ReadonlyMap<string, PendingImage>,
) {
  const owned = state
    .field(uploadRanges)
    .filter((range) => !range.paused && images.get(range.id)?.uploadedUrl);
  if (!owned.length) return [];
  const source = state.doc.toString();
  const tree = analyzeUploadSource(source).tree;

  return owned
    .flatMap((range) => {
      const image = images.get(range.id);
      if (
        range.paused ||
        !image?.uploadedUrl ||
        !isCommentContext(tree, range.from)
      )
        return [];
      const alt = (range.altOverride ?? image.alt)
        .replace(/[\\\[\]]/g, "\\$&")
        .replace(/[\r\n]/g, " ");

      return [
        {
          from: range.from,
          to: range.to,
          insert:
            range.imagePrefix !== undefined
              ? range.imagePrefix + image.uploadedUrl + range.imageSuffix
              : `![${alt}](${image.uploadedUrl})`,
        },
      ];
    })
    .sort((a, b) => a.from - b.from);
}

/** Registration uses the transaction's new positions. History restores ownership on undo. */
export function replaceWithUploads(
  state: EditorState,
  targets: ReadonlyArray<{
    from: number;
    to: number;
    imagePrefix?: string;
    imageSuffix?: string;
    altOverride?: string;
  }>,
  images: ReadonlyArray<Pick<PendingImage, "id"> & { altOverride?: string }>,
) {
  const insert = images.map((image) => uploadComment(image.id)).join("\n");
  const changes = state.changes(targets.map((range) => ({ ...range, insert })));
  const ranges = mapRanges(state.field(uploadRanges), changes);
  for (const target of targets) {
    let from = changes.mapPos(target.from, -1);
    for (const image of images) {
      ranges.push({
        altOverride: image.altOverride ?? target.altOverride,
        imagePrefix: target.imagePrefix,
        imageSuffix: target.imageSuffix,
        id: image.id,
        from,
        to: from + uploadComment(image.id).length,
      });
      from += uploadComment(image.id).length + 1;
    }
  }

  return {
    changes,
    effects: setUploadRanges.of(ranges),
    annotations: isolateHistory.of("full"),
  };
}

export function insertUploadPlaceholders(
  view: EditorView,
  images: ReadonlyArray<Pick<PendingImage, "id">>,
) {
  if (!images.length) return;
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to).trim();
  const attachments = images.map((image, index) => ({
    ...image,
    ...(index === 0 && selected ? { altOverride: selected } : {}),
  }));
  const spec = replaceWithUploads(view.state, [{ from, to }], attachments);
  view.dispatch({ ...spec, selection: { anchor: spec.changes.mapPos(to, 1) } });
  view.focus();
}
