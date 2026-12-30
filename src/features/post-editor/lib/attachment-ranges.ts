import { invertedEffects, isolateHistory } from "@codemirror/commands";
import { markdownLanguage } from "@codemirror/lang-markdown";
import {
  StateEffect,
  StateField,
  type ChangeDesc,
  type Transaction,
} from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { imageUploadTargets } from "./image-destinations";

export interface AttachmentTarget {
  from: number;
  to: number;
  kind: "insert" | "image" | "legacy";
  url?: string;
  reference?: boolean;
  alt?: string;
  separator?: string;
  order?: number;
}

export interface AttachmentRange extends AttachmentTarget {
  key: number;
  order: number;
  uploadId: string;
  label: string;
  paused?: boolean;
  blocked?: boolean;
}

interface Anchor {
  pos: number;
  offset: number;
}

interface RestoreRange {
  range: AttachmentRange;
  start: Anchor;
  end: Anchor;
  completed: boolean;
}

function mapAnchor(anchor: Anchor, changes: ChangeDesc): Anchor {
  return { ...anchor, pos: changes.mapPos(anchor.pos, -1) };
}

const restoreRanges = StateEffect.define<readonly RestoreRange[]>({
  map: (ranges, changes) =>
    ranges.map(({ range, start, end, completed }) => ({
      range,
      completed,
      start: mapAnchor(start, changes),
      end: mapAnchor(end, changes),
    })),
});
export const addRanges = StateEffect.define<readonly AttachmentRange[]>();
export const removeRanges = StateEffect.define<readonly number[]>();
export const resumeRanges = StateEffect.define<string>();
export const completeRange = StateEffect.define<number>();
export const blockRange = StateEffect.define<number>();

function mapRange(
  range: AttachmentRange,
  order: number,
  completedOrder: number,
  transaction: Transaction,
) {
  const { changes, startState } = transaction;
  const { from, to } = range;
  let removed = false;
  changes.iterChangedRanges((start, end) => {
    if (from !== to) {
      // Insertion at the edge does not modify the owned image or selected text.
      removed ||= start < to && end > from;

      return;
    }
    if (start < end) {
      const selection = startState.selection.main;
      removed ||=
        (start < from && from < end) ||
        (!transaction.isUserEvent("undo") &&
          !transaction.isUserEvent("redo") &&
          completedOrder < 0 &&
          !selection.empty &&
          start <= from &&
          from <= end &&
          selection.from <= from &&
          from <= selection.to);
    }
  });
  if (from === to) {
    if (removed) return null;
    // When two uploads share a position, earlier slots stay to the left of a
    // completion and later slots move to its right, regardless of arrival order.
    const side = completedOrder >= 0 && order > completedOrder ? 1 : -1;
    const pos = changes.mapPos(from, side);

    return { ...range, from: pos, to: pos };
  }

  const mappedFrom = changes.mapPos(from, 1);
  const mappedTo = changes.mapPos(to, -1);
  if (
    range.kind === "image" &&
    range.url !== undefined &&
    !changes.empty &&
    (removed || range.reference)
  ) {
    // A reference definition can change the destination outside the mapped
    // usage. Drop stale ownership before the upload can block or overwrite it.
    const sameImage =
      mappedFrom < mappedTo &&
      imageUploadTargets(transaction.newDoc.toString(), range.url).some(
        (target) => target.from === mappedFrom && target.to === mappedTo,
      );
    if (!sameImage) return null;
  } else if (removed) return null;

  return { ...range, from: mappedFrom, to: mappedTo };
}

function applyRangeChanges(
  ranges: readonly AttachmentRange[],
  transaction: Transaction,
): readonly AttachmentRange[] {
  const completion = transaction.effects.find((effect) =>
    effect.is(completeRange),
  )?.value;
  const changedRanges = transaction.effects.some(
    (effect) =>
      effect.is(addRanges) ||
      effect.is(removeRanges) ||
      effect.is(restoreRanges) ||
      effect.is(resumeRanges) ||
      effect.is(completeRange) ||
      effect.is(blockRange),
  );
  if (!changedRanges && (!transaction.docChanged || ranges.length === 0))
    return ranges;

  const completedOrder = ranges.findIndex(({ key }) => key === completion);
  const removed = new Set(
    transaction.effects.flatMap((effect) =>
      effect.is(removeRanges) ? effect.value : [],
    ),
  );
  const next = ranges.flatMap((range, order) => {
    if (range.key === completion || removed.has(range.key)) return [];
    const mapped = mapRange(range, order, completedOrder, transaction);

    return mapped ? [mapped] : [];
  });

  for (const effect of transaction.effects) {
    if (effect.is(addRanges)) next.push(...effect.value);
    if (effect.is(restoreRanges)) {
      for (const { range, start, end } of effect.value) {
        next.push({
          ...range,
          from: transaction.changes.mapPos(start.pos, -1) + start.offset,
          to: transaction.changes.mapPos(end.pos, -1) + end.offset,
        });
      }
    }
    if (effect.is(resumeRanges)) {
      for (const range of next) {
        if (range.uploadId === effect.value) range.paused = false;
      }
    }
    if (effect.is(blockRange)) {
      const range = next.find(({ key }) => key === effect.value);
      if (range) range.blocked = true;
    }
  }

  // Slot order is stable across retries, including when history
  // restores only one of several co-located widgets.
  return next.sort((a, b) => a.order - b.order);
}

function invertPosition(pos: number, changes: ChangeDesc): Anchor {
  let anchor = { pos: changes.mapPos(pos, -1), offset: 0 };
  changes.iterChangedRanges((from, to, insertedFrom) => {
    if (from <= pos && pos <= to) {
      anchor = { pos: insertedFrom, offset: pos - from };
    }
  });

  return anchor;
}

class AttachmentWidget extends WidgetType {
  constructor(private label: string) {
    super();
  }

  eq(other: AttachmentWidget) {
    return this.label === other.label;
  }

  toDOM(view: EditorView) {
    const element = view.dom.ownerDocument.createElement("span");
    element.className = "cm-pending-attachment";
    element.textContent = this.label;
    element.setAttribute("aria-hidden", "true");

    return element;
  }
}

export const attachmentRanges = StateField.define<readonly AttachmentRange[]>({
  create: () => [],
  update: applyRangeChanges,
  provide: (field) => [
    EditorView.decorations.from(field, (ranges) =>
      Decoration.set(
        ranges.map(({ to, label }) =>
          Decoration.widget({
            widget: new AttachmentWidget(label),
            side: -1,
          }).range(to),
        ),
        true,
      ),
    ),
    invertedEffects.of((transaction) => {
      const before = transaction.startState.field(field);
      const after = applyRangeChanges(before, transaction);
      if (before === after) return [];
      const beforeKeys = new Set(before.map(({ key }) => key));
      const afterKeys = new Set(after.map(({ key }) => key));
      const completion = transaction.effects.find((effect) =>
        effect.is(completeRange),
      )?.value;
      const redoCompletion = transaction.effects
        .flatMap((effect) => (effect.is(restoreRanges) ? effect.value : []))
        .find(({ completed }) => completed)?.range.key;
      const added = after.filter(
        ({ key }) => !beforeKeys.has(key) && key !== redoCompletion,
      );
      const deleted = before.filter(({ key }) => !afterKeys.has(key));

      return [
        ...(added.length ? [removeRanges.of(added.map(({ key }) => key))] : []),
        ...(redoCompletion === undefined
          ? []
          : [completeRange.of(redoCompletion)]),
        ...(deleted.length
          ? [
              restoreRanges.of(
                deleted.map((range) => ({
                  range: {
                    ...range,
                    paused: range.paused || completion === range.key,
                    blocked: completion === range.key ? false : range.blocked,
                  },
                  completed: completion === range.key,
                  start: invertPosition(range.from, transaction.changes),
                  end: invertPosition(range.to, transaction.changes),
                })),
              ),
            ]
          : []),
      ];
    }),
  ],
});

export const attachmentHistory = isolateHistory.of("full");

export function addAttachmentRanges(
  targets: readonly AttachmentRange[],
  replaced: readonly number[] = [],
) {
  return {
    effects: [removeRanges.of(replaced), addRanges.of(targets)],
    annotations: attachmentHistory,
  };
}

/** Old reserved comments are only recovery targets when parsed as comments. */
export function legacyAttachmentComments(source: string) {
  if (!source.includes("<!-- pyosh-upload:")) return [];
  const ranges: Array<{ id: string; from: number; to: number }> = [];
  const cursor = markdownLanguage.parser.parse(source).cursor();
  do {
    if (cursor.name !== "Comment" && cursor.name !== "CommentBlock") continue;
    for (let parent = cursor.node.parent; parent; parent = parent.parent) {
      if (parent.name === "Image") break;
      if (parent.name === "Document") {
        const text = source.slice(cursor.from, cursor.to);
        for (const match of text.matchAll(/<!-- pyosh-upload:([\s\S]*?)-->/g)) {
          const from = cursor.from + match.index!;
          ranges.push({
            id: match[1].trim(),
            from,
            to: from + match[0].length,
          });
        }
      }
    }
  } while (cursor.next());

  return ranges;
}
