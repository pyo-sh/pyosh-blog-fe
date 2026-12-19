import { EditorView } from "@codemirror/view";
import type { Text } from "@codemirror/state";

interface Anchor {
  line: number;
  top: number;
}

// Only an attached split preview subscribes to editor geometry updates.
const geometryListeners = new WeakMap<EditorView, () => void>();

export const scrollSyncGeometryListener = EditorView.updateListener.of(
  (update) => {
    if (update.geometryChanged || update.docChanged || update.viewportChanged) {
      geometryListeners.get(update.view)?.();
    }
  },
);

export function attachScrollSync(
  editorView: EditorView,
  previewEl: HTMLElement,
) {
  const editorScroll = editorView.scrollDOM;
  let frame = 0;
  let active = true;
  let dirty = true;
  let source: string | null = null;
  let checkedDoc: Text | null = null;
  let matchesSource = false;
  let anchors: Anchor[] = [];
  const resizeObserver = new ResizeObserver(() => invalidate());

  const measureAnchors = () => {
    const origin =
      previewEl.getBoundingClientRect().top +
      previewEl.clientTop -
      previewEl.scrollTop;
    anchors = Array.from(
      previewEl.querySelectorAll<HTMLElement>(
        ":scope > .markdown-content > [data-source-line]",
      ),
      (element) => ({
        line: Number(element.dataset.sourceLine),
        top: element.getBoundingClientRect().top - origin,
      }),
    );
    dirty = false;
  };

  const sync = () => {
    frame = 0;
    if (!active || source === null) return;

    const doc = editorView.state.doc;
    if (checkedDoc !== doc) {
      checkedDoc = doc;
      matchesSource = doc.toString() === source;
    }
    if (!matchesSource) return;

    if (dirty) measureAnchors();

    const editorScrollable =
      editorScroll.scrollHeight - editorScroll.clientHeight;
    const previewScrollable = previewEl.scrollHeight - previewEl.clientHeight;
    const scrollTop = editorScroll.scrollTop;

    if (editorScrollable <= 0 || previewScrollable <= 0 || scrollTop <= 0) {
      previewEl.scrollTop = 0;

      return;
    }
    if (scrollTop >= editorScrollable - 1) {
      previewEl.scrollTop = previewScrollable;

      return;
    }
    if (anchors.length === 0) return;

    const height = scrollTop - editorView.documentPadding.top;
    const line = doc.lineAt(editorView.lineBlockAtHeight(height).from).number;
    // Find the two surrounding source blocks, including offscreen editor lines.
    let low = 0;
    let high = anchors.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (anchors[mid].line <= line) low = mid + 1;
      else high = mid;
    }

    const before = anchors[low - 1];
    const after = anchors[low];
    const startY = before
      ? editorView.lineBlockAt(doc.line(before.line).from).top
      : -editorView.documentPadding.top;
    const endY = after
      ? editorView.lineBlockAt(doc.line(after.line).from).top
      : editorView.contentHeight - editorView.documentPadding.top;
    const startTop = before?.top ?? 0;
    const endTop = after?.top ?? previewEl.scrollHeight;
    const fraction =
      endY > startY
        ? Math.max(0, Math.min(1, (height - startY) / (endY - startY)))
        : 0;
    previewEl.scrollTop = Math.max(
      0,
      Math.min(previewScrollable, startTop + (endTop - startTop) * fraction),
    );
  };

  const schedule = () => {
    if (active && frame === 0) frame = window.requestAnimationFrame(sync);
  };
  const invalidate = () => {
    dirty = true;
    schedule();
  };
  const onEditorScroll = () => {
    active = true;
    schedule();
  };
  const onPreviewInput = () => {
    active = false;
  };
  const previewInputEvents = [
    "wheel",
    "pointerdown",
    "touchstart",
    "keydown",
  ] as const;
  previewInputEvents.forEach((event) =>
    previewEl.addEventListener(event, onPreviewInput, { passive: true }),
  );
  editorScroll.addEventListener("scroll", onEditorScroll, { passive: true });
  previewEl.addEventListener("load", invalidate, true);
  previewEl.addEventListener("error", invalidate, true);
  geometryListeners.set(editorView, schedule);

  return {
    setSource(nextSource: string | null) {
      source = nextSource?.replace(/\r\n?/g, "\n") ?? null;
      checkedDoc = null;
      resizeObserver.disconnect();
      if (source === null) {
        dirty = true;

        return;
      }
      resizeObserver.observe(previewEl);
      const content = previewEl.querySelector(":scope > .markdown-content");
      if (content) {
        resizeObserver.observe(content);
        Array.from(content.children).forEach((block) =>
          resizeObserver.observe(block),
        );
      }
      invalidate();
    },
    dispose() {
      geometryListeners.delete(editorView);
      resizeObserver.disconnect();
      previewInputEvents.forEach((event) =>
        previewEl.removeEventListener(event, onPreviewInput),
      );
      editorScroll.removeEventListener("scroll", onEditorScroll);
      previewEl.removeEventListener("load", invalidate, true);
      previewEl.removeEventListener("error", invalidate, true);
      if (frame !== 0) window.cancelAnimationFrame(frame);
    },
  };
}
