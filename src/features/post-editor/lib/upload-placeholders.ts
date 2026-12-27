import { invertedEffects, isolateHistory } from "@codemirror/commands";
import { markdownLanguage } from "@codemirror/lang-markdown";
import {
  EditorState,
  StateEffect,
  StateField,
  type ChangeDesc,
} from "@codemirror/state";
import type { PendingImage } from "./image-handler";
import type { EditorView } from "@codemirror/view";

export interface UploadRange {
  imagePrefix?: string;
  imageSuffix?: string;
  id: string;
  from: number;
  to: number;
}
export interface UploadEditorSession {
  state?: EditorState;
}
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
          for (const { range, anchor, offset } of effect.value) {
            const from = transaction.changes.mapPos(anchor, -1) + offset;
            next.push({
              ...range,
              from,
              to: from + uploadComment(range.id).length,
            });
          }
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

            return { range, anchor, offset };
          });

        return removed.length ? [restoreUploadRanges.of(removed)] : [];
      }),
  });

export const resumeUploadCompletion = StateEffect.define<null>();
export const uploadCompletionPaused = StateField.define<boolean>({
  create: () => false,
  update(value, transaction) {
    if (transaction.effects.some((effect) => effect.is(resumeUploadCompletion)))
      return false;
    // Undo of completion is an intentional editing action. Do not immediately
    // reapply it and trap the user in the same undo event.

    return transaction.docChanged ? transaction.isUserEvent("undo") : value;
  },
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
        "Link",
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

/** Reserved comments pasted as text never acquire ownership or trigger a replacement. */
export function reservedUploadRanges(source: string): UploadRange[] {
  if (!source.includes("<!-- pyosh-upload:")) return [];
  const ranges: UploadRange[] = [];
  const tree = markdownLanguage.parser.parse(source);
  for (const match of source.matchAll(/<!-- pyosh-upload:([\s\S]*?)-->/g)) {
    if (isCommentContext(tree, match.index!))
      ranges.push({
        id: match[1].trim(),
        from: match.index!,
        to: match.index! + match[0].length,
      });
  }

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
  const owned = state.field(uploadRanges);
  if (
    state.field(uploadCompletionPaused, false) ||
    !owned.length ||
    !images.size
  )
    return [];
  const source = state.doc.toString();
  const tree = markdownLanguage.parser.parse(source);

  return owned
    .flatMap((range) => {
      const image = images.get(range.id);
      if (!image?.uploadedUrl || !isCommentContext(tree, range.from)) return [];
      const alt = image.alt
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
  }>,
  images: ReadonlyArray<Pick<PendingImage, "id">>,
) {
  const insert = images.map((image) => uploadComment(image.id)).join("\n");
  const changes = state.changes(targets.map((range) => ({ ...range, insert })));
  const ranges = mapRanges(state.field(uploadRanges), changes);
  for (const target of targets) {
    let from = changes.mapPos(target.from, -1);
    for (const image of images) {
      ranges.push({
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
  const spec = replaceWithUploads(view.state, [{ from, to }], images);
  view.dispatch({ ...spec, selection: { anchor: spec.changes.mapPos(to, 1) } });
  view.focus();
}
